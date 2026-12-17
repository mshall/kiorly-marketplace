# Gestion commerciale : offres, prix et remises

> Le hub Business pour les offres, propositions de prix et promotions. La plupart des modifications se font sur la page Plans ; ce hub montre l'état et les liens.

## Objectif {#purpose}

La gestion commerciale est un hub au-dessus des systèmes existants de plans, prix et promotions. Il ne tient pas de second catalogue. Il montre les propositions de prix en attente, les changements planifiés, les promotions en attente d'approbation et l'état du prix du plan Dental, et vous envoie vers la page où chaque chose se modifie.

## À qui s'adresse ce guide {#who}

Les postes Finance, Marketing et Opérations de l'espace Business, les publicateurs de prix et les propriétaires de la plateforme.

## Autorisations requises {#permissions}

Lecture : capacité cc.commercial_management.read. Proposer un prix exige un poste d'écriture (marketing, publicateur de prix, administrateur Business, etc.) ; approuver un prix est réservé à un super administrateur ou publicateur de prix qui n'est PAS le proposant. Les postes réservés à la marketplace ne peuvent pas proposer ici et l'API les refuse.

## Prérequis {#prerequisites}

Le commutateur Commercial Management est activé (CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED). Les prix appartiennent à chaque produit (Clinic, Pharmacy, Lab) ; si un produit est injoignable, ses prix ne s'affichent pas.

## Où le trouver {#where}

Espace Business, entrée Commercial management de la barre latérale (groupe Money).

## Chemin de navigation {#navigation}

Espace Business, Commercial management, puis un onglet de panneau. Offres, droits, cycles de facturation, remises et contrats entreprise renvoient vers Plans (/kiorly-plans).

## Aperçu de l'écran {#screen}

Une rangée d'onglets : Vue d'ensemble, Produits et offres, Droits, Tarification, Cycles de facturation, Remises, Essais, Abonnements, Contrats entreprise, Simulateur, Changements planifiés, Approbations, Analyses, Historique, Prix du plan Dental. Chaque panneau nomme les systèmes existants qu'il réutilise. La vue d'ensemble affiche des compteurs ; l'historique, les changements planifiés et les approbations affichent un tableau de propositions de prix.

## Explication des champs {#fields}

Vue d'ensemble : propositions en attente, changements planifiés, promotions en attente, note de synchronisation publique. Colonnes de l'historique : id, produit, plan, marché, montant avec devise, état, début. Sur Plans, une version de prix a marché, devise, période (mois ou année), prix par (clinique ou médecin), montant, médecins inclus, montant facultatif par médecin supplémentaire, heure de début facultative et note pour l'approbateur.

## Pas à pas {#steps}

1. Ouvrez la gestion commerciale et lisez les compteurs.
2. Pour changer un prix, ouvrez Tarification ou Produits et suivez le lien vers Plans.
3. Sur Plans, choisissez le plan, puis Nouvelle version de prix, et renseignez marché, devise, période, unité et montant.
4. Choisissez Prévisualiser l'impact et lisez le nombre d'abonnés touchés, la variation du revenu mensuel récurrent et les avertissements.
5. Choisissez Proposer ce prix. Rien n'est encore publié.
6. Un autre super administrateur ou publicateur de prix ouvre la proposition (boîte d'approbations), approuve ou rejette, en confirmant sa connexion par MFA si demandé.
7. Vérifiez la proposition dans l'historique : état et heure de début.

## Résultat attendu {#result}

La proposition apparaît dans l'historique en PENDING. Après approbation par une autre personne, elle devient active à son heure de début (ou à l'approbation si l'heure est vide) ; les abonnés passent au nouveau prix à leur prochain renouvellement après préavis. La page d'accueil l'affiche en environ une minute.

## Exemple synthétique {#example}

Synthétique : proposez le plan Clinic Pro, marché EG, devise EGP, MONTHLY, par clinique, montant 1000.00 (nombre synthétique, pas un vrai prix). L'aperçu indique 3 abonnés synthétiques qui passeraient au renouvellement. Après approbation par un second approbateur, l'historique montre la ligne APPROVED avec son début.

## États {#states}

Proposition de prix : PENDING, APPROVED, REJECTED, WITHDRAWN. Version de prix d'un plan : Active, Planifiée, Remplacée. Promotion : brouillon, en attente d'approbation, publiée, annulée. Prix du plan Dental : NO_ACTIVE_PRICE tant qu'un prix n'est pas proposé et approuvé ; la console n'en invente jamais.

## Approbations {#approvals}

Chaque prix suit le principe exécutant-contrôleur : un autre super administrateur ou publicateur de prix approuve, avec une MFA récente. Les promotions (remises) exigent aussi un publicateur autre que le proposant, et une promotion approuvée peut être retirée aussitôt avec un motif. L'auto-approbation est bloquée par l'écran et par l'API.

## Erreurs courantes {#errors}

Commercial Management est désactivé : commutateur d'environnement à false. FORBIDDEN_WORKSPACE : un poste réservé à la marketplace a tenté de proposer. Montant refusé : chiffres avec au plus deux décimales. Produit injoignable : ses prix ne s'affichent pas ; rien n'est perdu ; réessayez.

## Dépannage {#troubleshooting}

Pas d'écran Remises : les promotions existent comme API (admin/kiorly-offers) avec brouillon, aperçu, soumission, approbation, rejet et retrait, mais la console n'a pas encore de page ; demandez à un ingénieur. Les compteurs affichent un tiret : la source n'a pas répondu. La page d'accueil n'affiche pas le nouveau prix : vérifiez l'heure de début et que la proposition est approuvée.

## Annulation et récupération {#undo}

Retirez une proposition encore en attente. Un prix publié est remplacé par une nouvelle proposition (l'ancienne version reste dans l'historique). Une promotion peut être annulée avec un motif ; cela ne touche ni les prix ni les abonnements existants.

## Sécurité {#security}

Aucune donnée de carte ou de banque n'apparaît ici. Un changement de prix exige deux personnes différentes et une MFA récente. Chaque proposition, approbation et annulation est auditée. Un avertissement de l'aperçu (forte variation, prix nul) n'est qu'un conseil ; la décision reste à l'approbateur.

## Articles liés {#related}

Boîte d'approbations, Provider 360, Glossaire.

## Glossaire {#glossary}

Proposition : version de prix demandée qui ne publie rien avant approbation. Exécutant-contrôleur : une personne propose, une autre décide. Droit : fonctionnalité incluse dans un plan.

## Dernière version vérifiée {#verified}

Vérifié sur la version main@60bce35c le 2026-12-17 en lisant la page de la console et son API ; version de l'article 1.0.0. Si la console a changé depuis, fiez-vous à l'écran et signalez l'écart avec le bouton de retour.
