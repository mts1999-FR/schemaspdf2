# Simulateur de schémas électriques — version PWA (hors ligne)

Application web installable sur téléphone, tablette et ordinateur. Une fois installée, elle s'ouvre et fonctionne **sans réseau** : import de PDF, folios photo, déclarations, simulation, forçages.

## 1. Mettre l'application en ligne (une seule fois)

Une PWA doit être servie en **HTTPS** depuis une adresse web. Deux solutions gratuites :

**Netlify Drop (le plus simple, 2 minutes)**
1. Décompressez l'archive.
2. Allez sur https://app.netlify.com/drop et glissez le dossier `simulateur-schemas-pwa`.
3. Netlify donne une adresse du type `https://nom-au-hasard.netlify.app`. Créez un compte gratuit pour la garder et la renommer.

**GitHub Pages**
1. Créez un dépôt, déposez-y le contenu du dossier (fichiers à la racine).
2. Paramètres du dépôt → Pages → « Deploy from a branch » → branche `main`, dossier `/ (root)`.
3. L'adresse est `https://votre-compte.github.io/nom-du-depot/`.

> L'application fonctionne dans un sous-dossier ; aucun réglage n'est nécessaire.

## 2. Installer sur le téléphone

Ouvrez l'adresse **une première fois avec du réseau**, puis :

- **iPhone / iPad** : dans **Safari**, bouton Partager → « Sur l'écran d'accueil ».
- **Android** : dans **Chrome**, menu ⋮ → « Installer l'application » (ou « Ajouter à l'écran d'accueil »).
- **Ordinateur** : dans Chrome ou Edge, icône d'installation dans la barre d'adresse.

L'icône orange « Schémas » lance ensuite l'application en plein écran, même en mode avion.

## 3. Lecture du texte sur les photos (optionnel)

Le bouton **Lire** (à côté de Repère et Bornes) lit le texte encadré :
- **PDF avec texte** : lecture directe, toujours disponible hors ligne.
- **Photos / PDF scannés** : moteur Tesseract embarqué. Avec du réseau, appuyez une fois sur **« Installer la lecture des photos »** (panneau Déclarations, ≈ 11 Mo). Ensuite il fonctionne hors ligne. Vérifiez toujours le texte lu (surligné en vert).

## 4. Où sont mes données ?

Tout est enregistré **sur l'appareil** (PDF, photos, déclarations), dans le stockage de l'application. Rien n'est envoyé sur internet.

- **« Mes schémas »** : rouvrir un PDF ou un projet photo, ou le supprimer.
- **« Exporter une sauvegarde complète »** : un fichier `.json` contenant le PDF ou les photos et toutes les déclarations. Gardez-le ailleurs (cloud, ordinateur) : supprimer l'application ou effacer les données du navigateur efface aussi les schémas.
- **« Restaurer une sauvegarde »** : réimporte ce fichier, sur le même appareil ou un autre (transfert téléphone → ordinateur, par exemple).

## 5. Mettre à jour l'application

Après avoir modifié des fichiers, changez la ligne `const VERSION = 'v1';` dans `sw.js` (`'v2'`, `'v3'`…) puis redéposez le dossier sur l'hébergement. Au lancement suivant avec du réseau, l'application propose « Nouvelle version disponible — Mettre à jour ». Les schémas enregistrés sont conservés.

## Contenu du dossier

| Fichier | Rôle |
|---|---|
| `index.html`, `app.js` | l'application |
| `sw.js` | service worker : fonctionnement hors ligne, mises à jour |
| `manifest.webmanifest`, `icon-*.png` | installation sur l'écran d'accueil |
| `pdf.min.js`, `pdf.worker.min.js` | lecture des PDF (pdf.js) |
| `demo.js` | schéma d'exemple |
