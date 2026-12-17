# Rapports et exports sécurisés

> Lancez un rapport dans la console et demandez un export limité dans le temps, revérifié au téléchargement.

## Objectif {#purpose}

Les rapports montrent des chiffres par domaine et marché. Un export produit un fichier sous contrôles renforcés. Les sources absentes restent vides : jamais de zéros inventés.

## À qui s'adresse ce guide {#who}

Les postes ayant accès aux rapports dans leur espace.

## Autorisations requises {#permissions}

Capacité cc.reporting.read. Données limitées à vos marchés et espace. Certains exports exigent l'approbation d'une seconde personne.

## Prérequis {#prerequisites}

Le commutateur de rapports est activé (CONTROL_CENTER_REPORTING_ENABLED).

## Où le trouver {#where}

Entrée Reporting de la barre latérale.

## Chemin de navigation {#navigation}

Reporting, /control-center/reporting.

## Aperçu de l'écran {#screen}

Sélecteurs de domaine, marché et regroupement ; Lancer le rapport ; tableau ; Demander un export sécurisé ; liste de vos exports.

## Explication des champs {#fields}

Domaine, marché, regroupement. Export : définition du rapport et motif.

## Pas à pas {#steps}

1. Choisissez domaine, marché et regroupement.
2. Lancez le rapport et lisez le tableau.
3. Demandez un export sécurisé avec un motif.
4. Si une approbation est requise, une seconde personne approuve dans Approvals.
5. Téléchargez avant expiration ; reconnectez-vous avec MFA si demandé.

## Résultat attendu {#result}

Un CSV aux cellules protégées contre les formules, qui expire après 4 h (défaut) et peut être révoqué.

## Exemple synthétique {#example}

Synthétique : domaine Prestataires, marché EG, regroupé par état d'abonnement ; export avec le motif 'synthetic check'. Le fichier liste des comptes synthétiques par état.

## États {#states}

Export : demandé, en attente d'approbation, prêt, expiré, révoqué, refusé.

## Approbations {#approvals}

Les exports sensibles exigent l'approbation d'une autre personne.

## Erreurs courantes {#errors}

Rapports désactivés : commutateur false. Export refusé : données cliniques ou hors périmètre. Expiré : redemandez.

## Dépannage {#troubleshooting}

Une cellule est vide : sa source n'est pas connectée, c'est dit honnêtement. Téléchargement refusé : votre accès a changé depuis la demande.

## Annulation et récupération {#undo}

Révoquez un export que vous ne voulez plus téléchargeable.

## Sécurité {#security}

Les données cliniques sont toujours refusées. L'accès est revérifié au téléchargement, au départ ou à la révocation. Fichiers conservés 24 h.

## Articles liés {#related}

Boîte d'approbations, Registre des prestataires, Glossaire.

## Glossaire {#glossary}

Protégé des formules : les cellules débutant par = sont neutralisées.

## Dernière version vérifiée {#verified}

Vérifié sur la version main@60bce35c le 2026-12-17 en lisant la page de la console et son API ; version de l'article 1.0.0. Si la console a changé depuis, fiez-vous à l'écran et signalez l'écart avec le bouton de retour.
