# Alignements : la Règle et le garde-fou

Deux outils pour que rien ne « dépasse » dans Cockpit :

- **la Règle**, dans Cockpit, pour voir les défauts et tout régler soi-même au pixel près ;
- **le garde-fou** (`scripts/ui-audit.cjs`), lancé par `scripts/check.sh` : une tâche qui ajoute un décalage échoue.

Les deux utilisent le même moteur, `public/align-audit.js`.

## Ce qui compte comme un défaut

| Défaut | Exemple |
|---|---|
| Bords presque alignés | deux cadres l’un sous l’autre dont les bords gauches sont à 2 px l’un de l’autre |
| Centres décalés | une icône 2 px plus haut que le libellé à côté d’elle |
| Espacements irréguliers | trois puces espacées de 6, 6 et 8 px |
| Dépasse de son cadre / Coupé par son cadre | un bouton qui sort de sa carte, un texte rogné par le bord |
| Chevauchement | deux éléments voisins qui se recouvrent |
| Texte coupé sans « … » | un titre tronqué net au bord |

« Presque » veut dire un écart de plus de 0,5 px et d’au plus 4 px : en dessous, c’est un arrondi ; au-delà, un choix de mise en page. Ne sont comparés que des éléments proches (moins de 48 px), dans un même cadre ou deux cadres imbriqués. Un gros caractère (32 px et plus, comme l’heure) peut être calé sur le dessin de sa première lettre, en retrait de 3 à 5 px de sa boîte : c’est ce bord que l’œil voit. Le moteur ignore les textes réservés aux lecteurs d’écran, le contenu des blocs repliés, les logos, les zones qui défilent sur leur axe de défilement, et tout ce qui porte l’attribut `data-align-ignore`.

## La Règle (dans Cockpit)

Ouverture : **Paramètres › Apparence › Règle d’alignement**, le raccourci **Alt+Maj+R**, ou `?regle` dans l’adresse.

- **Déplacer** (actif dès l’ouverture) : on **attrape un élément dans la page et on le pose** où on veut, sans rien calculer.
  - Il **s’aimante** (à 6 px près) aux bords et aux axes de ses voisins visibles et aux bords intérieurs de ses conteneurs : des guides roses montrent sur quoi il s’est calé, une étiquette donne le décalage. **Alt** : sans aimant (Alt+Maj : seulement à l’horizontale ou à la verticale). Grille 8 affichée : il s’aimante aussi à la grille.
  - Les **poignées** (coins et côtés) changent la taille, avec le même aimant ; le côté opposé reste en place.
  - Le premier clic attrape l’objet entier (bouton, carte, image) ; **double-clic** pour descendre dans ce qu’il contient. Au doigt : toucher pour sélectionner, puis glisser l’élément sélectionné (ailleurs, le doigt fait défiler la page).
  - **Ctrl+Z** annule, **Ctrl+Maj+Z** (ou Ctrl+Y) rétablit. Les flèches décalent encore de 1 px (Maj : 8 px).
  - Par défaut, le geste ne vaut que pour **cet élément**, sur ce thème et cet écran ; le panneau Élément permet de l’étendre à ses semblables ou partout.
  - Pendant le geste, les actions de Cockpit sont suspendues (un clic ne lance rien) ; fermez la Règle pour utiliser la page normalement.
- **Défauts** : la liste des défauts de la vue affichée, avec leur écart en pixels, dessinés sur la page. Un clic sur un défaut le montre et sélectionne l’élément en cause. La liste se met à jour quand la page change.
- **Survol** (en mode Déplacer) : la boîte de l’élément (marges en orange, remplissage en vert, dimensions) et ses quatre bords prolongés sur tout l’écran. Un clic sélectionne l’élément, sans déclencher l’action de Cockpit. Une fois un élément sélectionné, le survol d’un autre affiche les distances entre les deux.
- **Repères**, **Grille 8** (grille de 8 px, plus marquée tous les 32 px), **Contours** (le contour de chaque élément) : affichages d’aide.
- **Élément** : mesures (position, taille, distance aux bords du parent) et réglages au chiffre près, pour ce que le glisser ne fait pas :
  - décalage X / Y : les **flèches du clavier** déplacent l’élément de 1 px, de 8 px avec **Maj** ;
  - marges, remplissage, largeur, hauteur, espace entre enfants, arrondi, taille et interligne du texte ;
  - alignement des enfants, répartition, alignement de l’élément lui-même, alignement du texte.

  Dans un champ, **↑ / ↓** changent la valeur (Maj : 8, Alt : 0,5) ; un nombre seul compte en pixels ; un champ vidé retire le réglage.
  La cible se choisit : **cet élément seulement**, **ses semblables** (même composant au même endroit) ou **partout**. Par défaut, un réglage ne vaut que pour le thème et l’écran (bureau, tablette, téléphone) affichés ; décochez pour l’étendre.
- **Réglages** : tout ce qui a été changé, à modifier, retirer, ou **copier en CSS**.

Les réglages s’appliquent dès la saisie et sont enregistrés dans Cockpit, communs à tous les appareils (`<dossier d’état>/ui-overrides.json`, routes `GET`/`PUT /api/ui-overrides`, feuille produite : `GET /api/ui-overrides.css`). Si le serveur ne répond pas (tablette servie par Home Assistant), ils restent sur l’appareil. Seules des propriétés de mise en page connues sont acceptées, avec des valeurs vérifiées : un réglage ne peut ni masquer ni injecter quoi que ce soit. Un réglage dont la cible n’a ni classe ni identifiant est ignoré : il toucherait n’importe quelle page.

Pour les rendre définitifs dans le code : demandez à une tâche « intègre les réglages de la Règle » — elle lit `/api/ui-overrides.css`, reporte chaque réglage dans la feuille de style du composant, puis les retire de la Règle.

## Le garde-fou (`scripts/ui-audit.cjs`)

Lancé par `scripts/check.sh` après les tests. Il démarre un Cockpit jetable (`scripts/ui-audit-server.cjs` : vrai serveur, veille figée avec des titres courts, longs et sans espace, heure figée au 15 janvier 2026 à 10 h), ouvre chaque page — Mon bureau, Agents, Projets, Pièces, Veille, Streaming, Jeux, Système — en **téléphone** (390 × 844), **tablette** (1180 × 820) et **ordinateur** (1440 × 900), et lance l’audit. Mon bureau, Pièces et Système sont ouvertes une seconde fois avec une **maison de démonstration** connectée (`scripts/ui-audit-home.cjs` : pièces, lampes, capteurs, listes et agenda fictifs, imités dans le navigateur ; pages `overview@maison`, `home@maison`, `system@maison` et `system@maison2`), soit 36 vues en tout. Durée : une à deux minutes (trois onglets en parallèle).

Tout défaut absent de la référence `tests/fixtures/ui-align-baseline.json` fait échouer le check, après une seconde mesure qui écarte un chargement tardif. Sans Chromium (CI, poste Windows) ou avec trop peu de mémoire, l’étape est ignorée.

La référence est vide : aucune des 36 vues n’a de défaut. Elle ne fait que diminuer :

```sh
node scripts/ui-audit.cjs                                   # le contrôle du check
node scripts/ui-audit.cjs --all                             # liste aussi les défauts connus
node scripts/ui-audit.cjs --themes instrument --views desktop --pages overview --shots /tmp/regle   # captures annotées
node scripts/ui-audit.cjs --views tablet --pages news --probe "document.querySelector('.rss-tools').getBoundingClientRect().left"   # mesurer
node scripts/ui-audit.cjs --update                          # retire de la référence les défauts corrigés
node scripts/ui-audit.cjs --update --accept "raison"        # admet un défaut nouveau : choix assumé, daté dans _accepted
```

Un défaut se corrige dans la feuille de style du composant, jamais dans la référence. `--accept` est réservé à un écart voulu par le design, avec sa raison.
