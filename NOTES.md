# Notes de suivi — Annales TSI

État au **dimanche 6 décembre 2026, 23 h 15**. Ce fichier est commité : le dépôt GitHub est **public**, donc rien de secret ici (les clés restent dans `~/.config/annales-tsi/.env` sur le Dell).

## Où on en est

| Étape | État |
|---|---|
| 1. Squelette (dépôt, site, Supabase, RLS, inscription par code, profil, chapitres) | ✅ finie |
| 2. Serveur de fichiers sur le Dell (vérif. JWT + RLS, Tailscale Funnel, démarrage auto) | ✅ finie |
| 3. Collecte des sujets et rapports officiels maths + PC 2018-2026, page d'import admin | ✅ finie |
| 4. Extraction en exercices (texte d'abord, Sonnet, nuit 1 h-7 h, page de validation) | ✅ finie, **extraction en cours** (voir plus bas) |
| 5. Recherche (filtres, plein texte, sens avec bge-m3, fonction hybride) | ✅ finie |
| 6. Entraînement (page exercice, indices, corrigé généré, statut perso, couverture) | ✅ finie |
| 7. Assistant (chat) | ⏭️ **prochaine étape**, pas commencée |
| 8. Extension (années anciennes, SII/modélisation/info, français/langues, oraux) | à faire |
| 9. Finitions (stats par chapitre, export PDF LaTeX, sauvegardes automatiques) | à faire |

Aucune étape n'est à moitié faite : la 6 est terminée, testée, poussée et déployée.

## Contenu au 6 décembre

- 54 sujets officiels (CCINP : Maths, Physique-Chimie ; Centrale : Maths 1-2, Physique-chimie 1-2), 2018-2026, avec leurs rapports (sauf rapport Centrale 2026, pas encore publié).
- 3 sujets découpés et validés (CCINP Maths 2024, PC 2024, PC 2019) = 11 exercices, tous indexés pour la recherche par sens.
- 1 jeu d'indices et 1 corrigé généré (CCINP Maths 2024, exercice 1 « Autour de la série harmonique »).
- **51 extractions en file**, traitées la nuit (1 h-7 h, 6 sujets par nuit) : environ 9 nuits.

## Prochaine chose à faire

**Étape 7 — l'assistant** : chat dans le site ; le message part dans `jobs` (type `chat`), le worker récupère le contexte (exercice en cours, recherche hybride dans la base et dans les fichiers privés de l'utilisateur), lance `claude -p --model sonnet`, et renvoie la réponse en LaTeX avec les exercices cités en liens, affichée en direct. Mode « indice » par défaut. Limite de messages par jour et par utilisateur, réglable (à ajouter dans `app_settings.job_daily_limits`, clé `chat`).

À vérifier au passage :
- seuil de pertinence de la recherche par sens (`p_max_distance`, 0,6 par défaut) une fois plus d'exercices extraits ;
- rythme d'extraction selon la consommation d'abonnement.

## À faire de ton côté

- [ ] **Valider les brouillons** chaque matin : Admin → tableau → « valider ». Le PDF est à gauche, les exercices à droite.
- [ ] **Me dire si le panneau PDF s'affiche** dans la page de validation (je n'ai pas pu le vérifier : mon navigateur de test n'a pas de lecteur PDF).
- [ ] **Importer un premier corrigé** (UPS, UPSTI, cahier-de-prepa…) depuis Admin, puis cliquer sur « Extraire » à côté : l'extraction des corrigés est prête mais n'a jamais tourné sur un vrai document.
- [ ] Facultatif : corriger CCINP Maths 2024, exercice 2 (« k de 1 à n − 1 » au lieu de « 1 à n » dans le sujet original), extrait avant la règle « ne pas corriger les coquilles ».
- [ ] Facultatif : `sudo reboot` pour vérifier que tout repart seul (services + Funnel).
- [ ] Donner le code d'inscription à tes amis quand tu veux (il est dans le `.env`).
- [ ] Rien à acheter, aucune clé à créer pour l'instant. L'étape 7 n'a pas besoin de nouveau compte.

## Comptes, clés et réglages (où sont les choses)

| Quoi | Où |
|---|---|
| Secrets (Supabase : clés, mot de passe BDD, jeton d'accès ; code d'inscription) | `~/.config/annales-tsi/.env` sur le Dell (droits 600), jamais commité |
| Projet Supabase | `annales-tsi` (région Irlande) ; jeton d'accès personnel `annales-dell` |
| GitHub | dépôt public `sneaqix/annales-tsi`, site sur GitHub Pages ; le Dell pousse avec la clé de déploiement `~/.ssh/github_annales` (alias SSH `github-annales`) |
| Tailscale | compte gratuit, machine `annales`, Funnel → `https://annales.tail49bd5a.ts.net` |
| Admin du site | compte `louison` (seul admin) |
| Modèle Claude des tâches automatiques | `server/worker/config.json` → `"model": "sonnet"` |
| Modèle d'embeddings | même fichier → `embedding.model` (bge-m3 en Q8_0) |
| Plage de nuit, sujets par nuit | Supabase, `app_settings.extract_window` (1 h-7 h, 6) |
| Limites quotidiennes par utilisateur | Supabase, `app_settings.job_daily_limits` (20 demandes d'indices, 5 corrigés) |

## Services sur le Dell (systemd utilisateur, démarrent au boot)

| Service | Rôle |
|---|---|
| `annales-files` | serveur de fichiers PDF (port 8787, exposé par Tailscale Funnel) |
| `annales-worker` | tâches Claude (extraction la nuit ; indices et corrigés à toute heure) + indexation des exercices |
| `annales-ollama` | bge-m3 pour la recherche par sens (CPU) |

Commandes utiles :
- état : `systemctl --user status annales-files annales-worker annales-ollama`
- journaux (problèmes seulement) : `journalctl --user -u annales-worker -p warning`
- arrêter l'extraction de nuit : `systemctl --user stop annales-worker` (relancer : `start`)
- vider la file d'extraction : SQL `update jobs set status = 'cancelled' where type = 'extract' and status = 'queued';`

## Points connus

- Si Tailscale est installé sur un autre appareil, Chrome peut y afficher « PC hors ligne » (accès réseau local bloqué). Sans Tailscale sur l'appareil, tout marche.
- Pas testé : le message « PC hors ligne » sur les boutons d'indices et de corrigé (worker muet depuis plus de 3 minutes) ; l'affichage sur téléphone des pages des étapes 4 à 6.
- Pas encore de bouton pour supprimer ou régénérer des indices.
