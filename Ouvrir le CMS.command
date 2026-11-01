#!/bin/bash
# Double-cliquer dans le Finder pour ouvrir l'interface d'édition du portfolio (macOS).
cd "$(dirname "$0")" || exit 1

echo "Récupération des dernières modifications…"
git pull --ff-only || echo "Attention : impossible de récupérer les modifications en ligne, on continue avec la version de cet ordinateur."

if [ ! -d node_modules ] || [ package-lock.json -nt node_modules ]; then
  echo "Installation des outils…"
  npm install || exit 1
fi

echo
echo "L'interface s'ouvre dans le navigateur. Pour l'arrêter : fermer cette fenêtre."
npm run cms
