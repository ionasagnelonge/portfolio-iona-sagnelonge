# Portfolio — Iona Sagnelonge

Site statique (Vite), déployé automatiquement sur GitHub Pages à chaque push sur `main`.

## Installation sur Mac (une seule fois)

1. **Outils Apple** (git et Python) : ouvrir l’app Terminal, taper `xcode-select --install`,
   valider la fenêtre qui s’ouvre et attendre la fin de l’installation.
2. **Node.js** : télécharger la version « LTS » sur https://nodejs.org et lancer l’installeur.
3. **Pillow** (optimisation des images) : dans le Terminal, `pip3 install --user pillow`.
4. **Se présenter à git** (nom et e-mail des publications) :

   ```sh
   git config --global user.name "Iona Sagnelonge"
   git config --global user.email "adresse-du-compte-github@exemple.fr"
   ```

5. **Clé SSH pour GitHub** (permet de publier sans mot de passe) :

   ```sh
   ssh-keygen -t ed25519 -C "adresse-du-compte-github@exemple.fr"   # Entrée 3 fois
   pbcopy < ~/.ssh/id_ed25519.pub                                   # copie la clé
   ```

   Sur github.com : photo de profil → Settings → SSH and GPG keys → New SSH key, coller, enregistrer.
   Puis vérifier avec `ssh -T git@github.com` (répondre `yes`) : le message doit dire « Hi ionasagnelonge! ».
6. **Télécharger le projet** (environ 1 Go, quelques minutes) :

   ```sh
   cd ~/Documents
   git clone git@github.com:ionasagnelonge/portfolio-iona-sagnelonge.git
   ```

Ensuite, à chaque fois : double-cliquer sur **`Ouvrir le CMS.command`** dans le dossier
`Documents/portfolio-iona-sagnelonge`. Il récupère les dernières modifications, installe ce qui
manque et ouvre l’interface dans le navigateur. Fermer la fenêtre du Terminal pour l’arrêter.

## Éditer les projets depuis l’interface

```sh
npm install
pip install pillow
npm run cms      # ouvre http://localhost:5173/cms/
```

L’interface permet de créer, modifier, réordonner et supprimer les projets : titre, catégories,
résumé, méta (préfixe, partenaire, année), description, textes en anglais, images ordonnées
(glisser-déposer, ★ pour la couverture, ⟳ pour tourner d’un quart de tour), vidéos YouTube dans
le carrousel, recadrage de la miniature de la grille et sticker. Le bouton **Introduction et contact**
modifie le texte d’introduction de l’accueil (français et anglais), l’e-mail, le téléphone et l’Instagram.

- **Enregistrer** (ou Ctrl+S) écrit `projects.json`, range les originaux envoyés dans `data/`
  et lance l’optimisation des images.
- **Publier sur GitHub** fait un commit de `data/`, `public/content/` et `public/images/`
  puis un `git push` : le site se met à jour tout seul. Les autres fichiers ne sont jamais publiés
  par ce bouton. Il faut que `git push` fonctionne déjà depuis ce poste (clé SSH configurée).

L’interface n’existe qu’en local (`npm run cms` / `npm run dev`), pas sur le site en ligne.

## Modifier le contenu à la main

Tout le contenu est dans **`public/content/projects.json`** :

- `site` : `edito` (introduction de l’accueil), `skills` (compétences) et `cv` (page Infos), `email`, `phone`,
  `instagram`, `credits` et `legal` (mentions en bas de la page Infos).
- `categories` : disciplines, avec leur glyphe (dessin tiré de la police Feroniapi) et leur couleur.
- **Anglais** : chaque texte peut avoir sa traduction dans un champ voisin suffixé `_en`
  (`title_en`, `edito_en`, `items_en`, `label_en`…). Sans traduction, le site affiche le français.
- `projects` : un objet par projet, **dans l’ordre d’affichage**.
  - `folder` : nom du dossier dans `data/` contenant les originaux.
  - `images` : noms des fichiers, dans l’ordre voulu. `cover` : l’image de la grille des projets.
  - `sticker` : l’image détourée du mur d’accueil (voir plus bas).
  - `summary`, `body` (paragraphes séparés par une ligne vide), `credits`, `links`.
  - Une vidéo YouTube se range parmi les images sous la forme `"youtube:<identifiant>"`.
  - `rotations` : `{ "image.jpg": 90 }`, rotation en degrés (sens horaire) appliquée par l’optimisation.
  - `coverCrop` : recadrage 3:2 de la miniature (`file`, `x`, `y`, `w`, `h` en fractions de l’image).

Modifier un texte ne nécessite rien d’autre que d’éditer ce fichier.

## Stickers de la page d’accueil

L’accueil est un mur de stickers, un par projet. Tant qu’un projet n’a pas de sticker,
sa couverture est affichée façon photo à bord blanc.

1. Exporter l’image détourée en **PNG avec fond transparent** (environ 1500 px de large suffit).
2. La déposer dans `data/stickers/`.
3. Dans `projects.json`, renseigner le champ `sticker` du projet : `"sticker": "ours.png"`.
4. Lancer l’optimisation des images (ci-dessous) : le contour blanc est ajouté automatiquement
   autour de la silhouette ; l’ombre est ajoutée par le site.

## Ajouter ou changer des images

1. Déposer les originaux (JPG, PNG, TIFF, GIF animé, CMYK… peu importe) dans `data/<dossier>/`.
2. Les référencer dans `projects.json`.
3. Lancer l’optimisation :

   ```sh
   pip install pillow
   python scripts/optimize_images.py          # seulement les images nouvelles ou modifiées
   python scripts/optimize_images.py --force  # tout régénérer
   ```

Le script produit des WebP en 640 / 1280 / 2000 px de large dans `public/images/`, convertit le CMYK
en sRGB, applique la rotation EXIF, supprime les métadonnées (dont la géolocalisation des photos de
téléphone) et écrit `public/content/images.json` (dimensions, couleur moyenne, aperçu flou).
Committer ensuite `public/images/` et `public/content/images.json`.

## Développement

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # génère dist/
```

`scripts/extract_glyphs.py` régénère `src/glyphs.js` (dessins de la police en SVG) si l’on veut
utiliser d’autres glyphes — nécessite `pip install fonttools`.

## Polices

- Feroniapi (tous les textes et les glyphes) — `src/assets/fonts/`.
