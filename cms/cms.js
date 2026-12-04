/* Interface du CMS local : édition de public/content/projects.json et des images des projets.
   Les échanges avec le disque et git passent par l'API du plugin Vite (cms/server.js). */

const STICKER_FOLDER = "stickers";
const PREFIXES = ["pour le", "pour la", "pour l’", "pour", "avec le", "avec la", "avec", "en collaboration avec"];

const EN_FIELDS = ["title_en", "summary_en", "body_en", "credits_en"];
const CARD_RATIO = 3 / 2; // format des miniatures de la grille des projets

const state = {
  content: null,
  images: {},
  current: 0,
  view: "project", // "project" : un projet ; "site" : introduction et contact
  dirty: false,
  edited: new WeakSet(), // projets modifiés depuis le dernier enregistrement
  fresh: new WeakSet(), // projets jamais enregistrés : leur identifiant suit le titre
  previews: new Map(), // aperçus locaux des images envoyées, avant optimisation
  busy: false
};

const $ = (selector, root = document) => root.querySelector(selector);
const listEl = $("[data-projects]");
const editorEl = $("[data-editor]");
const statusEl = $("[data-status]");
const toastEl = $("[data-toast]");
const dialogEl = $("[data-dialog]");

/* ---------- Utilitaires ---------- */

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function slugify(value) {
  return (
    value
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "projet"
  );
}

function uniqueSlug(base, project) {
  let slug = base;
  for (let n = 2; state.content.projects.some((other) => other !== project && other.slug === slug); n++) slug = `${base}-${n}`;
  return slug;
}

function move(array, from, to) {
  array.splice(to, 0, array.splice(from, 1)[0]);
}

async function api(path, options = {}) {
  const response = await fetch(`/__cms/${path}`, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok && !("ok" in data)) throw new Error(data.error || `${path} : ${response.status}`);
  return data;
}

let toastTimer;
function toast(message, { error = false, duration = 3500 } = {}) {
  toastEl.textContent = message;
  toastEl.classList.toggle("is-error", error);
  toastEl.classList.add("is-visible");
  clearTimeout(toastTimer);
  if (duration) toastTimer = setTimeout(() => toastEl.classList.remove("is-visible"), duration);
}

// Ouvre la boîte de dialogue ; résout avec la valeur du bouton choisi.
function ask({ title, html = "", actions }) {
  $("[data-dialog-title]", dialogEl).textContent = title;
  $("[data-dialog-content]", dialogEl).innerHTML = html;
  $("[data-dialog-actions]", dialogEl).innerHTML = [...actions]
    .reverse()
    .map(({ label, value, kind = "" }) => `<button class="button ${kind}" value="${value}">${escapeHtml(label)}</button>`)
    .join("");
  dialogEl.returnValue = "";
  dialogEl.showModal();
  return new Promise((resolve) => dialogEl.addEventListener("close", () => resolve(dialogEl.returnValue), { once: true }));
}

function setBusy(busy) {
  state.busy = busy;
  document.querySelectorAll("[data-save], [data-publish]").forEach((button) => (button.disabled = busy));
}

/* ---------- Modèle ---------- */

const currentProject = () => state.content.projects[state.current];

function touch(project = currentProject()) {
  state.dirty = true;
  if (project) state.edited.add(project);
  renderList();
}

function imageKey(group, name) {
  return `${group}/${name}`.normalize("NFC");
}

function previewUrl(group, folder, name) {
  const local = state.previews.get(imageKey(folder, name));
  if (local) return local;
  const meta = state.images[imageKey(group, name)];
  if (meta) return `/${meta.srcset[0].src}`;
  return `/__cms/data/${encodeURIComponent(folder)}/${encodeURIComponent(name)}`;
}

function metaLine(project) {
  const { prefix, name } = project.partner ?? {};
  const partner = name ? [prefix, name].filter(Boolean).join(" ") : "";
  return [partner, project.year].filter(Boolean).join(", ");
}

/* Vidéos YouTube : rangées parmi les images sous la forme « youtube:<id> ». */

function youtubeId(entry) {
  return /^youtube:([\w-]{6,})$/.exec(String(entry))?.[1] ?? null;
}

// Identifiant d'une vidéo à partir d'un lien (watch, youtu.be, shorts, embed) ou de l'identifiant seul.
function parseYoutube(value) {
  const text = value.trim();
  if (/^[\w-]{11}$/.test(text)) return text;
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    const host = url.hostname.replace(/^(www|m|music)\./, "");
    if (host === "youtu.be") return url.pathname.slice(1).split("/")[0] || null;
    if (host === "youtube.com" || host === "youtube-nocookie.com") {
      if (url.searchParams.get("v")) return url.searchParams.get("v");
      const match = /^\/(?:embed|shorts|live|v)\/([\w-]+)/.exec(url.pathname);
      return match?.[1] ?? null;
    }
  } catch {
    // Pas un lien.
  }
  return null;
}

// Couverture affichée : la couverture choisie si c'est une image du projet, sinon la première image.
function coverOf(project) {
  const images = project.images.filter((name) => !youtubeId(name));
  return images.includes(project.cover) ? project.cover : (images[0] ?? "");
}

// Rotation demandée (degrés, sens horaire) et rotation déjà appliquée par l'optimisation.
const rotationOf = (project, name) => project.rotations?.[name] ?? 0;
function appliedRotation(project, name) {
  if (state.previews.has(imageKey(project.folder, name))) return 0;
  return state.images[imageKey(project.slug, name)]?.rotate ?? 0;
}
const pendingRotation = (project, name) => (rotationOf(project, name) - appliedRotation(project, name) + 360) % 360;

// Nettoie un projet avant écriture : couverture valide, champs vides retirés.
function tidy(project) {
  project.cover = coverOf(project);
  if (project.coverCrop && project.coverCrop.file !== project.cover) delete project.coverCrop;
  if (project.partner) {
    if (project.partner.name_en !== undefined && !project.partner.name_en.trim()) delete project.partner.name_en;
    if (!project.partner.name && !project.partner.prefix && !project.partner.name_en) delete project.partner;
  }
  if (project.credits !== undefined && !project.credits.trim()) delete project.credits;
  EN_FIELDS.forEach((key) => {
    if (project[key] !== undefined && !project[key].trim()) delete project[key];
  });
  if (project.rotations) {
    Object.keys(project.rotations).forEach((name) => {
      if (!project.images.includes(name) || !project.rotations[name]) delete project.rotations[name];
    });
    if (!Object.keys(project.rotations).length) delete project.rotations;
  }
}

function tidySite(site) {
  if (Array.isArray(site.edito_en) && !site.edito_en.length) delete site.edito_en;
}

// Paragraphes séparés par une ligne vide <-> liste de paragraphes.
const toParagraphs = (text) => text.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
const fromParagraphs = (list) => (list ?? []).join("\n\n");

/* ---------- Liste des projets ---------- */

const searchEl = $("[data-search]");

// Le projet correspond-il à la recherche (titre, année, partenaire ou catégorie) ?
function matches(project, query) {
  if (!query) return true;
  const labels = project.categories.map((key) => state.content.categories[key]?.label ?? key);
  const text = [project.title, project.year, project.partner?.name, ...labels].join(" ");
  const fold = (value) => value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return fold(text).includes(fold(query));
}

function renderList() {
  const projects = state.content.projects;
  const query = searchEl.value.trim();
  const last = projects.length - 1;
  listEl.innerHTML = projects
    .map((project, index) => {
      if (!matches(project, query)) return "";
      const current = state.view === "project" && index === state.current;
      const cover = coverOf(project);
      const thumb = cover ? `background-image: url(&quot;${escapeHtml(previewUrl(project.slug, project.folder, cover))}&quot;)` : "";
      const videos = project.images.filter(youtubeId).length;
      const images = project.images.length - videos;
      const sub = [
        project.year,
        images ? `${images} img.` : "sans image",
        videos ? `${videos} vidéo${videos > 1 ? "s" : ""}` : ""
      ]
        .filter(Boolean)
        .join(" · ");
      return `<li draggable="true" data-index="${index}" class="${current ? "is-current" : ""}">
        <span class="projects__thumb" style="${thumb}"></span>
        <span class="projects__text">
          <span class="projects__title">${escapeHtml(project.title || "Sans titre")}</span>
          <span class="projects__sub">${escapeHtml(sub)}</span>
        </span>
        ${state.edited.has(project) ? `<span class="projects__dirty" title="Non enregistré">●</span>` : ""}
        ${
          current
            ? `<span class="projects__moves">
                <button type="button" data-move="top" title="Tout en haut" ${index === 0 ? "disabled" : ""}>⤒</button>
                <button type="button" data-move="up" title="Monter (Alt+↑)" ${index === 0 ? "disabled" : ""}>↑</button>
                <button type="button" data-move="down" title="Descendre (Alt+↓)" ${index === last ? "disabled" : ""}>↓</button>
              </span>`
            : ""
        }
      </li>`;
    })
    .join("");
  const shown = listEl.children.length;
  $("[data-count]").textContent = query ? `${shown} sur ${projects.length} projets` : `${projects.length} projets`;
  $("[data-site]").classList.toggle("is-current", state.view === "site");
  updateStatusDirty();
}

function revealCurrent() {
  listEl.querySelector(".is-current")?.scrollIntoView({ block: "nearest" });
}

function moveCurrent(where) {
  if (state.view !== "project") return;
  const from = state.current;
  const to = { top: 0, up: from - 1, down: from + 1 }[where];
  if (to < 0 || to >= state.content.projects.length || to === from) return;
  move(state.content.projects, from, to);
  state.current = to;
  touch(null);
  revealCurrent();
}

searchEl.addEventListener("input", renderList);

listEl.addEventListener("click", (event) => {
  const item = event.target.closest("li");
  if (!item) return;
  const moveButton = event.target.closest("[data-move]");
  if (moveButton) return moveCurrent(moveButton.dataset.move);
  state.current = Number(item.dataset.index);
  state.view = "project";
  renderList();
  renderEditor();
});

$("[data-site]").addEventListener("click", () => {
  state.view = "site";
  renderList();
  renderEditor();
});

sortable(listEl, "li", (from, to) => {
  const current = currentProject();
  move(state.content.projects, from, to);
  state.current = state.content.projects.indexOf(current);
  touch(null);
});

// Réordonne par glisser-déposer les éléments `selector` de `container`.
function sortable(container, selector, onMove) {
  let from = null;
  container.addEventListener("dragstart", (event) => {
    const item = event.target.closest(selector);
    if (!item) return;
    from = Number(item.dataset.index);
    item.classList.add("is-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/x-cms-index", String(from));
  });
  container.addEventListener("dragover", (event) => {
    const item = event.target.closest(selector);
    if (from === null || !item) return;
    event.preventDefault();
    container.querySelectorAll(".is-over").forEach((el) => el !== item && el.classList.remove("is-over"));
    item.classList.add("is-over");
  });
  container.addEventListener("drop", (event) => {
    const item = event.target.closest(selector);
    if (from === null || !item) return;
    event.preventDefault();
    const to = Number(item.dataset.index);
    if (to !== from) onMove(from, to);
  });
  container.addEventListener("dragend", () => {
    from = null;
    container.querySelectorAll(".is-over, .is-dragging").forEach((el) => el.classList.remove("is-over", "is-dragging"));
  });
}

/* ---------- Éditeur d'un projet ---------- */

// Textes du site : introduction de l'accueil (français et anglais) et contacts de la page Infos.
function renderSiteEditor() {
  const site = state.content.site;
  editorEl.innerHTML = `
    <section class="card">
      <h2>Introduction <code>edito</code></h2>
      <p class="field__help" style="margin: -0.5rem 0 0.9rem">Le texte qui glisse sur le mur de stickers, sur la page d’accueil.</p>
      <label class="field">
        <span class="field__label">Français</span>
        <textarea class="input" name="site:edito">${escapeHtml(fromParagraphs(site.edito))}</textarea>
      </label>
      <label class="field">
        <span class="field__label">Anglais</span>
        <textarea class="input" name="site:edito_en" placeholder="${escapeHtml(fromParagraphs(site.edito))}">${escapeHtml(fromParagraphs(site.edito_en))}</textarea>
        <p class="field__help">Laisser une ligne vide entre deux paragraphes. Sans texte anglais, le français s’affiche.</p>
      </label>
    </section>

    <section class="card">
      <h2>Contact <code>page Infos</code></h2>
      <label class="field">
        <span class="field__label">E-mail</span>
        <input class="input" name="site:email" value="${escapeHtml(site.email)}" />
      </label>
      <label class="field">
        <span class="field__label">Téléphone</span>
        <input class="input" name="site:phone" value="${escapeHtml(site.phone)}" />
      </label>
      <label class="field">
        <span class="field__label">Instagram</span>
        <input class="input" name="site:instagram" value="${escapeHtml(site.instagram)}" placeholder="ionasticot" />
        <p class="field__help">Le pseudo, sans @ (ou le lien du profil).</p>
      </label>
    </section>

    <div class="actions">
      <button class="button button--primary" type="button" data-save>Enregistrer</button>
      <a class="bar__link" href="/#/infos" target="_blank" rel="noopener">Voir la page Infos</a>
    </div>`;
  setBusy(state.busy);
}

function renderEditor() {
  if (state.view === "site") return renderSiteEditor();
  const project = currentProject();
  if (!project) {
    editorEl.innerHTML = `<p class="empty">Aucun projet. Créez-en un avec « + Nouveau projet ».</p>`;
    return;
  }
  const categories = Object.entries(state.content.categories);
  const partner = project.partner ?? {};

  editorEl.innerHTML = `
    <section class="card">
      <label class="field">
        <span class="field__label">Titre <code>project__title</code></span>
        <input class="input input--title" name="title" value="${escapeHtml(project.title)}" required />
      </label>
      <div class="field">
        <span class="field__label">Catégories</span>
        <div class="chips">
          ${categories
            .map(
              ([key, category]) => `<label class="chip" style="--dot: ${category.color}">
                <input type="checkbox" name="category" value="${key}" ${project.categories.includes(key) ? "checked" : ""} />
                <span class="chip__dot"></span>${escapeHtml(category.label)}
              </label>`
            )
            .join("")}
        </div>
      </div>
    </section>

    <section class="card">
      <h2>Textes</h2>
      <label class="field">
        <span class="field__label">Résumé <code>project__summary</code></span>
        <input class="input" name="summary" value="${escapeHtml(project.summary)}" />
      </label>
      <div class="field">
        <span class="field__label">Méta <code>project__meta</code></span>
        <div class="row">
          <input class="input" name="prefix" list="prefixes" placeholder="pour le" value="${escapeHtml(partner.prefix)}" aria-label="Préfixe" />
          <input class="input" name="partner" placeholder="Partenaire ou commanditaire" value="${escapeHtml(partner.name)}" aria-label="Partenaire" />
          <input class="input" name="year" placeholder="Année" value="${escapeHtml(project.year)}" aria-label="Année" />
        </div>
        <datalist id="prefixes">${PREFIXES.map((prefix) => `<option value="${escapeHtml(prefix)}"></option>`).join("")}</datalist>
        <p class="preview-meta" data-meta-preview>${escapeHtml(metaLine(project)) || "—"}</p>
      </div>
      <label class="field">
        <span class="field__label">Description <code>project__body</code></span>
        <textarea class="input" name="body">${escapeHtml(project.body)}</textarea>
        <p class="field__help">Laisser une ligne vide entre deux paragraphes.</p>
      </label>
    </section>

    <details class="card" ${EN_FIELDS.some((key) => project[key]) || partner.name_en ? "open" : ""}>
      <summary>Textes en anglais</summary>
      <p class="field__help" style="margin: 0 0 0.9rem">Affichés quand le site est en anglais (bouton fr / en). Un champ vide reprend le texte français.
        Le préfixe du partenaire (« pour le », « avec »…) est traduit automatiquement.</p>
      <label class="field">
        <span class="field__label">Titre</span>
        <input class="input" name="title_en" value="${escapeHtml(project.title_en)}" placeholder="${escapeHtml(project.title)}" />
      </label>
      <label class="field">
        <span class="field__label">Résumé</span>
        <input class="input" name="summary_en" value="${escapeHtml(project.summary_en)}" placeholder="${escapeHtml(project.summary)}" />
      </label>
      <label class="field">
        <span class="field__label">Partenaire (si son nom change en anglais)</span>
        <input class="input" name="partner_en" value="${escapeHtml(partner.name_en)}" placeholder="${escapeHtml(partner.name)}" />
      </label>
      <label class="field">
        <span class="field__label">Description</span>
        <textarea class="input" name="body_en">${escapeHtml(project.body_en)}</textarea>
      </label>
      <label class="field">
        <span class="field__label">Crédits</span>
        <input class="input" name="credits_en" value="${escapeHtml(project.credits_en)}" placeholder="${escapeHtml(project.credits ?? "Photographs: …")}" />
      </label>
    </details>

    <section class="card">
      <h2>Images et vidéos</h2>
      <p class="field__help" style="margin: -0.5rem 0 0.9rem">Glisser pour réordonner. ★ choisit la couverture (grille des projets), ⟳ tourne l’image d’un quart de tour.</p>
      <ol class="gallery" data-gallery></ol>
      <label class="dropzone" data-drop="images">
        <input type="file" accept="image/*,.tif,.tiff,.svg" multiple />
        <span>Déposer des images ici ou <u>parcourir</u><br /><small>JPG, PNG, TIFF, GIF animé… en pleine résolution</small></span>
      </label>
      <div class="field video-field">
        <span class="field__label">Ajouter une vidéo YouTube au carrousel</span>
        <div class="video-field__row">
          <input class="input" data-video-url placeholder="https://www.youtube.com/watch?v=…" aria-label="Lien de la vidéo YouTube" />
          <button class="button" type="button" data-add-video>Ajouter</button>
        </div>
      </div>
    </section>

    <section class="card">
      <h2>Miniature <code>grille des projets</code></h2>
      <div class="cover" data-cover-preview></div>
    </section>

    <section class="card">
      <h2>Sticker</h2>
      <div class="sticker" data-sticker></div>
      <p class="field__help">PNG détouré sur fond transparent (environ 1500 px de large). Le contour blanc est ajouté automatiquement.
        Sans sticker, la couverture est affichée façon photo.</p>
    </section>

    <details class="card">
      <summary>Plus d’options</summary>
      <label class="field">
        <span class="field__label">Identifiant (adresse de la page)</span>
        <input class="input" name="slug" value="${escapeHtml(project.slug)}" pattern="[a-z0-9]+(-[a-z0-9]+)*" />
        <p class="field__help">#/projet/<span data-slug-preview>${escapeHtml(project.slug)}</span> — le changer casse les liens déjà partagés.</p>
      </label>
      <label class="field">
        <span class="field__label">Crédits</span>
        <input class="input" name="credits" value="${escapeHtml(project.credits)}" placeholder="Photographies : …" />
      </label>
    </details>

    <div class="actions">
      <button class="button button--primary" type="button" data-save>Enregistrer</button>
      <a class="bar__link" href="/#/projet/${escapeHtml(project.slug)}" target="_blank" rel="noopener" data-view>Voir la page</a>
      <button class="button button--danger" type="button" data-delete>Supprimer le projet</button>
    </div>`;

  renderGallery();
  renderSticker();
  setBusy(state.busy);
}

const FALLBACK = `onerror="this.replaceWith(Object.assign(document.createElement('span'), { textContent: 'Aperçu après enregistrement' }))"`;

function renderGallery() {
  const project = currentProject();
  const gallery = $("[data-gallery]", editorEl);
  const cover = coverOf(project);
  const last = project.images.length - 1;
  gallery.innerHTML = project.images
    .map((name, index) => {
      const video = youtubeId(name);
      const turn = video ? 0 : pendingRotation(project, name);
      const preview = video
        ? `<img src="https://i.ytimg.com/vi/${escapeHtml(video)}/mqdefault.jpg" alt="" loading="lazy" />`
        : `<img src="${escapeHtml(previewUrl(project.slug, project.folder, name))}" alt="" loading="lazy" style="rotate: ${turn}deg" ${FALLBACK} />`;
      return `<li class="thumb${video ? " thumb--video" : ""}" draggable="true" data-index="${index}">
        <div class="thumb__frame">${preview}</div>
        <span class="thumb__index">${index + 1}</span>
        ${name === cover ? `<span class="thumb__cover">Couverture</span>` : ""}
        ${video ? `<span class="thumb__cover thumb__cover--video">Vidéo</span>` : ""}
        <div class="thumb__tools">
          ${video ? "" : `<button class="icon-button${name === cover ? " is-on" : ""}" type="button" data-cover title="Utiliser comme couverture">★</button>`}
          ${video ? "" : `<button class="icon-button${rotationOf(project, name) ? " is-on" : ""}" type="button" data-rotate title="Tourner d’un quart de tour (sens horaire)">⟳</button>`}
          <button class="icon-button" type="button" data-left title="Avancer" ${index === 0 ? "hidden" : ""}>←</button>
          <button class="icon-button" type="button" data-right title="Reculer" ${index === last ? "hidden" : ""}>→</button>
          <button class="icon-button" type="button" data-remove title="Retirer du projet">×</button>
        </div>
        <span class="thumb__name" title="${escapeHtml(name)}">${escapeHtml(video ? `YouTube · ${video}` : name)}</span>
      </li>`;
    })
    .join("");
  renderCover();
}

/* ---------- Miniature : recadrage 3:2 de la couverture ---------- */

// Rectangle { x, y, w, h } en fractions de l'image -> position de l'image dans un cadre 3:2.
function cropStyle(crop) {
  return `width: ${100 / crop.w}%; height: ${100 / crop.h}%; left: ${(-crop.x / crop.w) * 100}%; top: ${(-crop.y / crop.h) * 100}%`;
}

// Le plus grand cadre 3:2 qui tient dans l'image (ratio largeur / hauteur), à un zoom donné, centré par défaut.
function cropFrame(ratio, zoom = 1, center = { cx: 0.5, cy: 0.5 }) {
  const w = (ratio >= CARD_RATIO ? CARD_RATIO / ratio : 1) / zoom;
  const h = (ratio >= CARD_RATIO ? 1 : ratio / CARD_RATIO) / zoom;
  const clamp = (value, max) => Math.min(Math.max(value, 0), max);
  return { x: clamp(center.cx - w / 2, 1 - w), y: clamp(center.cy - h / 2, 1 - h), w, h };
}

function renderCover() {
  const project = currentProject();
  const box = $("[data-cover-preview]", editorEl);
  if (!box) return;
  const cover = coverOf(project);
  if (!cover) {
    box.innerHTML = `<p class="field__help">Ajoutez une image au projet pour choisir sa miniature.</p>`;
    return;
  }
  const crop = project.coverCrop?.file === cover ? project.coverCrop : null;
  const src = escapeHtml(previewUrl(project.slug, project.folder, cover));
  box.innerHTML = `
    <div class="cover__frame">
      <img src="${src}" alt="" class="${crop ? "is-cropped" : ""}" style="${crop ? cropStyle(crop) : ""}" ${FALLBACK} />
    </div>
    <div class="cover__side">
      <p class="field__help">Telle qu’elle apparaît dans la grille des projets (format 3:2). Par défaut, l’image est centrée.</p>
      <div class="cover__actions">
        <button class="button" type="button" data-crop>Recadrer la miniature</button>
        ${crop ? `<button class="button" type="button" data-crop-reset>Revenir au centrage automatique</button>` : ""}
      </div>
    </div>`;
}

async function editCrop(project) {
  const cover = coverOf(project);
  if (!cover) return;
  if (pendingRotation(project, cover)) {
    return toast("Enregistrez d’abord : la couverture vient d’être tournée.", { error: true });
  }
  const src = previewUrl(project.slug, project.folder, cover);
  const image = await new Promise((resolve) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => resolve(null);
    element.src = src;
  });
  if (!image) return toast("Aperçu indisponible : enregistrez d’abord.", { error: true });

  const ratio = image.naturalWidth / image.naturalHeight;
  const saved = project.coverCrop?.file === cover ? project.coverCrop : null;
  const base = cropFrame(ratio);
  let zoom = saved ? Math.max(1, base.w / saved.w) : 1;
  let frame = saved ? { x: saved.x, y: saved.y, w: base.w / zoom, h: base.h / zoom } : base;

  const done = ask({
    title: "Recadrer la miniature",
    html: `
      <p class="field__help" style="margin-top: 0">Déplacer le cadre à la souris ; la glissière agrandit.</p>
      <div class="cropper" data-cropper style="aspect-ratio: ${ratio}; width: min(100%, calc(60vh * ${ratio}))">
        <img src="${escapeHtml(src)}" alt="" draggable="false" />
        <div class="cropper__frame" data-crop-frame></div>
      </div>
      <label class="cropper__zoom">Zoom <input type="range" min="1" max="4" step="0.01" value="${zoom}" data-crop-zoom /></label>`,
    actions: [
      { label: "Annuler", value: "cancel" },
      { label: "Appliquer", value: "apply", kind: "button--primary" }
    ]
  });

  const area = $("[data-cropper]", dialogEl);
  const box = $("[data-crop-frame]", dialogEl);
  const draw = () => {
    Object.assign(box.style, { left: `${frame.x * 100}%`, top: `${frame.y * 100}%`, width: `${frame.w * 100}%`, height: `${frame.h * 100}%` });
  };
  draw();

  $("[data-crop-zoom]", dialogEl).addEventListener("input", (event) => {
    zoom = Number(event.target.value);
    frame = cropFrame(ratio, zoom, { cx: frame.x + frame.w / 2, cy: frame.y + frame.h / 2 });
    draw();
  });

  let drag = null;
  box.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    box.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, y: event.clientY, start: { ...frame } };
  });
  box.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const rect = area.getBoundingClientRect();
    const x = drag.start.x + (event.clientX - drag.x) / rect.width;
    const y = drag.start.y + (event.clientY - drag.y) / rect.height;
    frame.x = Math.min(Math.max(x, 0), 1 - frame.w);
    frame.y = Math.min(Math.max(y, 0), 1 - frame.h);
    draw();
  });
  const stop = () => (drag = null);
  box.addEventListener("pointerup", stop);
  box.addEventListener("pointercancel", stop);

  if ((await done) !== "apply") return;
  const round = (value) => Math.round(value * 10000) / 10000;
  project.coverCrop = { file: cover, x: round(frame.x), y: round(frame.y), w: round(frame.w), h: round(frame.h) };
  renderCover();
  touch(project);
}

function renderSticker() {
  const project = currentProject();
  const box = $("[data-sticker]", editorEl);
  box.innerHTML = `
    ${
      project.sticker
        ? `<div class="thumb">
            <div class="thumb__frame"><img src="${escapeHtml(previewUrl(STICKER_FOLDER, STICKER_FOLDER, project.sticker))}" alt=""
              onerror="this.replaceWith(Object.assign(document.createElement('span'), { textContent: 'Aperçu après enregistrement' }))" /></div>
            <div class="thumb__tools"><button class="icon-button" type="button" data-remove-sticker title="Retirer le sticker">×</button></div>
            <span class="thumb__name" title="${escapeHtml(project.sticker)}">${escapeHtml(project.sticker)}</span>
          </div>`
        : ""
    }
    <label class="dropzone" data-drop="sticker">
      <input type="file" accept="image/png,image/webp,.png,.webp" />
      <span>${project.sticker ? "Remplacer le sticker" : "Déposer le sticker ici ou <u>parcourir</u>"}</span>
    </label>`;
}

/* Saisie : le modèle est mis à jour sans re-rendre le formulaire (le curseur reste en place). */
editorEl.addEventListener("input", (event) => {
  const { name, value } = event.target;
  if (name?.startsWith("site:")) {
    const key = name.slice(5);
    state.content.site[key] = key.startsWith("edito") ? toParagraphs(value) : value.trim();
    return touch(null);
  }
  const project = currentProject();
  if (!project || !name) return;

  if (EN_FIELDS.includes(name)) {
    project[name] = value;
    return touch(project);
  } else if (name === "partner_en") {
    project.partner ??= { prefix: "", name: "" };
    project.partner.name_en = value;
    return touch(project);
  } else if (name === "title") {
    project.title = value;
    if (state.fresh.has(project)) setSlug(project, uniqueSlug(slugify(value), project));
  } else if (name === "summary" || name === "body" || name === "year" || name === "credits") {
    project[name] = value;
  } else if (name === "prefix" || name === "partner") {
    project.partner ??= { prefix: "", name: "" };
    project.partner[name === "prefix" ? "prefix" : "name"] = value;
  } else if (name === "category") {
    project.categories = [...editorEl.querySelectorAll('[name="category"]:checked')].map((input) => input.value);
  } else if (name === "slug") {
    state.fresh.delete(project);
    project.slug = value;
    $("[data-slug-preview]", editorEl).textContent = value;
  } else {
    return;
  }
  $("[data-meta-preview]", editorEl).textContent = metaLine(project) || "—";
  touch(project);
});

function setSlug(project, slug) {
  project.slug = slug;
  const field = $('[name="slug"]', editorEl);
  if (field) field.value = slug;
  const preview = $("[data-slug-preview]", editorEl);
  if (preview) preview.textContent = slug;
}

editorEl.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (button?.matches("[data-save]")) return save();
  const project = currentProject();
  if (state.view !== "project" || !project || !button) return;
  const index = Number(button.closest("[data-index]")?.dataset.index);
  const name = project.images[index];

  if (button.matches("[data-cover]")) {
    project.cover = name;
  } else if (button.matches("[data-rotate]")) {
    project.rotations ??= {};
    project.rotations[name] = (rotationOf(project, name) + 90) % 360;
    if (!project.rotations[name]) delete project.rotations[name];
    // Le recadrage de la miniature ne correspond plus à l'image tournée.
    if (project.coverCrop?.file === name) delete project.coverCrop;
  } else if (button.matches("[data-left]")) {
    move(project.images, index, index - 1);
  } else if (button.matches("[data-right]")) {
    move(project.images, index, index + 1);
  } else if (button.matches("[data-remove]")) {
    project.images.splice(index, 1);
    if (project.rotations) delete project.rotations[name];
  } else if (button.matches("[data-add-video]")) {
    return addVideo(project);
  } else if (button.matches("[data-crop]")) {
    return editCrop(project);
  } else if (button.matches("[data-crop-reset]")) {
    delete project.coverCrop;
    renderCover();
    return touch(project);
  } else if (button.matches("[data-remove-sticker]")) {
    project.sticker = "";
    renderSticker();
    return touch(project);
  } else if (button.matches("[data-delete]")) {
    return removeProject(project);
  } else {
    return;
  }
  renderGallery();
  touch(project);
});

// Réordonnancement des images par glisser-déposer.
sortable(editorEl, ".gallery .thumb", (from, to) => {
  move(currentProject().images, from, to);
  renderGallery();
  touch();
});

function addVideo(project) {
  const field = $("[data-video-url]", editorEl);
  const id = parseYoutube(field.value);
  if (!id) return toast("Lien YouTube non reconnu.", { error: true });
  const entry = `youtube:${id}`;
  if (project.images.includes(entry)) return toast("Cette vidéo est déjà dans le carrousel.", { error: true });
  project.images.push(entry);
  field.value = "";
  renderGallery();
  touch(project);
  toast("Vidéo ajoutée à la fin du carrousel. Pensez à enregistrer.");
}

editorEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.target.matches("[data-video-url]")) {
    event.preventDefault();
    addVideo(currentProject());
  }
});

/* ---------- Envoi d'images ---------- */

async function upload(folder, file) {
  const query = new URLSearchParams({ folder, name: file.name });
  const { name } = await api(`upload?${query}`, { method: "POST", body: file });
  state.previews.set(imageKey(folder, name), URL.createObjectURL(file));
  return name;
}

async function addFiles(kind, files) {
  const project = currentProject();
  files = [...files].filter((file) => file.type.startsWith("image/") || /\.(tiff?|svg)$/i.test(file.name));
  if (!project || !files.length) return;
  if (!project.title.trim()) return toast("Donnez d’abord un titre au projet.", { error: true });

  try {
    if (kind === "sticker") {
      toast("Envoi du sticker…", { duration: 0 });
      project.sticker = await upload(STICKER_FOLDER, files[0]);
      renderSticker();
    } else {
      if (!project.folder) project.folder = project.slug;
      for (const [index, file] of files.entries()) {
        toast(`Envoi des images… ${index + 1}/${files.length}`, { duration: 0 });
        project.images.push(await upload(project.folder, file));
        renderGallery();
      }
    }
    touch(project);
    toast("Images ajoutées. Pensez à enregistrer.");
  } catch (error) {
    toast(`Envoi impossible : ${error.message}`, { error: true });
  }
}

editorEl.addEventListener("change", (event) => {
  const zone = event.target.closest("[data-drop]");
  if (zone && event.target.files?.length) {
    addFiles(zone.dataset.drop, event.target.files);
    event.target.value = "";
  }
});

editorEl.addEventListener("dragover", (event) => {
  const zone = event.target.closest("[data-drop]");
  if (!zone || !event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  zone.classList.add("is-over");
});
editorEl.addEventListener("dragleave", (event) => event.target.closest?.("[data-drop]")?.classList.remove("is-over"));
editorEl.addEventListener("drop", (event) => {
  const zone = event.target.closest("[data-drop]");
  if (!zone || !event.dataTransfer.files.length) return;
  event.preventDefault();
  zone.classList.remove("is-over");
  addFiles(zone.dataset.drop, event.dataTransfer.files);
});

/* ---------- Création, suppression ---------- */

$("[data-new]").addEventListener("click", () => {
  const project = {
    slug: "",
    title: "Nouveau projet",
    year: String(new Date().getFullYear()),
    categories: [],
    summary: "",
    partner: { prefix: "", name: "" },
    body: "",
    folder: "",
    cover: "",
    sticker: "",
    images: [],
    links: []
  };
  project.slug = uniqueSlug(slugify(project.title), project);
  state.content.projects.unshift(project);
  state.fresh.add(project);
  state.current = 0;
  state.view = "project";
  searchEl.value = "";
  touch(project);
  revealCurrent();
  renderEditor();
  const title = $('[name="title"]', editorEl);
  title.focus();
  title.select();
});

async function removeProject(project) {
  const choice = await ask({
    title: `Supprimer « ${project.title} » ?`,
    html: `<p>Le projet disparaîtra du site après enregistrement et publication. Les fichiers originaux restent dans <code>data/</code>.</p>`,
    actions: [
      { label: "Annuler", value: "cancel" },
      { label: "Supprimer", value: "delete", kind: "button--primary" }
    ]
  });
  if (choice !== "delete") return;
  state.content.projects.splice(state.content.projects.indexOf(project), 1);
  state.current = Math.min(state.current, state.content.projects.length - 1);
  touch(null);
  renderEditor();
}

/* ---------- Enregistrement, optimisation, publication ---------- */

async function save() {
  if (state.busy) return false;
  const titleless = state.content.projects.find((project) => !project.title.trim());
  if (titleless) {
    toast("Un projet n’a pas de titre.", { error: true });
    return false;
  }
  setBusy(true);
  try {
    state.content.projects.forEach(tidy);
    tidySite(state.content.site);
    toast("Enregistrement…", { duration: 0 });
    await api("content", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(state.content) });
    state.dirty = false;
    state.edited = new WeakSet();
    state.fresh = new WeakSet();
    renderList();

    toast("Optimisation des images… (peut prendre une minute pour de nouvelles images)", { duration: 0 });
    const result = await api("optimize", { method: "POST" });
    if (result.images) state.images = normalizeKeys(result.images);
    if (!result.ok) {
      toast("Le texte est enregistré, mais l’optimisation des images a échoué.", { error: true });
      await ask({
        title: "Optimisation des images impossible",
        html: `<pre>${escapeHtml(result.output)}</pre>`,
        actions: [{ label: "Fermer", value: "ok" }]
      });
      return false;
    }
    toast("Enregistré.");
    if (state.view === "project" && currentProject()) {
      renderGallery();
      renderSticker();
      $("[data-view]", editorEl).href = `/#/projet/${currentProject().slug}`;
    }
    return true;
  } catch (error) {
    toast(`Enregistrement impossible : ${error.message}`, { error: true });
    return false;
  } finally {
    setBusy(false);
    refreshStatus();
  }
}

$("[data-publish]").addEventListener("click", async () => {
  if (state.busy) return;
  if (state.dirty && !(await save())) return;

  const status = await api("status");
  if (!status.changes.length && !status.ahead) return toast("Tout est déjà publié.");

  const choice = await ask({
    title: "Publier sur GitHub",
    html: `
      <p>${status.changes.length} fichier(s) modifié(s) seront envoyés sur la branche <strong>${escapeHtml(status.branch)}</strong>.
        Le site sera mis à jour automatiquement quelques minutes après.</p>
      ${status.changes.length ? `<ul>${status.changes.map((file) => `<li>${escapeHtml(file)}</li>`).join("")}</ul>` : ""}
      <label class="field">
        <span class="field__label">Description de la modification</span>
        <input class="input" name="message" value="Mise à jour du contenu" data-message />
      </label>`,
    actions: [
      { label: "Annuler", value: "cancel" },
      { label: "Publier", value: "publish", kind: "button--primary" }
    ]
  });
  if (choice !== "publish") return;
  const message = $("[data-message]", dialogEl).value;

  setBusy(true);
  toast("Publication en cours…", { duration: 0 });
  try {
    const result = await api("publish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) });
    if (result.ok) {
      toast("Publié ! Le site sera à jour dans quelques minutes.", { duration: 6000 });
    } else {
      toast("La publication a échoué.", { error: true });
      await ask({
        title: "La publication a échoué",
        html: `<p>${escapeHtml(result.error)}</p><pre>${escapeHtml(result.log)}</pre>`,
        actions: [{ label: "Fermer", value: "ok" }]
      });
    }
  } catch (error) {
    toast(`Publication impossible : ${error.message}`, { error: true });
  } finally {
    setBusy(false);
    refreshStatus();
  }
});

/* ---------- État ---------- */

let lastStatus = null;

async function refreshStatus() {
  try {
    lastStatus = await api("status");
  } catch {
    lastStatus = null;
  }
  updateStatusDirty();
}

function updateStatusDirty() {
  let text = "Tout est publié";
  let pending = false;
  if (state.dirty) {
    text = "Modifications non enregistrées";
    pending = true;
  } else if (lastStatus && (lastStatus.changes.length || lastStatus.ahead)) {
    text = "Enregistré, pas encore publié";
    pending = true;
  } else if (!lastStatus) {
    text = "";
  }
  statusEl.textContent = text;
  statusEl.classList.toggle("is-pending", pending);
}

function normalizeKeys(images) {
  return Object.fromEntries(Object.entries(images).map(([key, value]) => [key.normalize("NFC"), value]));
}

window.addEventListener("beforeunload", (event) => {
  if (state.dirty) event.preventDefault();
});

window.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "s") {
    event.preventDefault();
    save();
  } else if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    event.preventDefault();
    moveCurrent(event.key === "ArrowUp" ? "up" : "down");
  }
});

/* ---------- Démarrage ---------- */

try {
  const { content, images } = await api("content");
  state.content = content;
  state.images = normalizeKeys(images);
  renderList();
  renderEditor();
  refreshStatus();
} catch (error) {
  editorEl.innerHTML = `<p class="empty">Le contenu n’a pas pu être chargé : ${escapeHtml(error.message)}</p>`;
}
