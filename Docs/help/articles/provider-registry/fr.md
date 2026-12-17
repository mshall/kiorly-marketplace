# Registre des prestataires

> Retrouvez les organisations de prestataires et lisez leurs dimensions d'état indépendantes dans un seul tableau. Lecture seule.

## Objectif {#purpose}

Le registre liste les organisations de prestataires (cliniques, pharmacies, laboratoires, etc.) de l'espace Business. Chaque ligne affiche côte à côte plusieurs états indépendants (acquisition, intégration, préparation commerciale, abonnement, activité, marketplace, conformité) pour situer une organisation sans l'ouvrir.

## À qui s'adresse ce guide {#who}

Les postes Succès client, Ventes, Opérations, Finance et Juridique de l'espace Business, et les propriétaires de la plateforme. Usage typique : trouver une organisation, filtrer un groupe (par exemple toutes les organisations STALE ou PAST_DUE), puis en ouvrir une pour son profil complet.

## Autorisations requises {#permissions}

Capacité : ouvrir le registre des prestataires (cc.provider_registry.read). En pratique, elle est détenue par les postes Business des rôles ci-dessus et par les propriétaires de la plateforme. Les postes réservés à la marketplace ne l'ont pas. Les lignes visibles sont aussi limitées aux marchés et organisations de votre affectation.

## Prérequis {#prerequisites}

Le commutateur Provider 360 doit être activé pour l'environnement (CONTROL_CENTER_PROVIDER_360_ENABLED). S'il est désactivé, la page l'indique et n'affiche aucune donnée.

## Où le trouver {#where}

Espace Business, entrée Provider 360 de la barre latérale (groupe Operate). Le sélecteur d'espace en haut doit être sur Business, ou ouvrez l'adresse directement.

## Chemin de navigation {#navigation}

Espace Business, puis Provider 360, qui ouvre /control-center/providers.

## Aperçu de l'écran {#screen}

Une barre de filtres, une ligne avec le nombre de résultats, le tableau des organisations et les boutons Précédent et Suivant. Le filtrage et la pagination se font sur le serveur : la page ne charge jamais tout le registre.

## Explication des champs {#fields}

Recherche : référence ou nom d'organisation. Marché : tous, EG, SA ou AE. Activité : ACTIVE, STALE, INACTIVE ou ACTIVITY_UNKNOWN. Acquisition : LEAD, IN_PIPELINE, WON ou LOST. Marketplace : LIVE, PAUSED ou OFF_MARKET. Préparation commerciale : READY, NOT_READY ou UNKNOWN. Abonnement : UNKNOWN, NEVER_SUBSCRIBED, ACTIVE_TRIAL, ACTIVE_PAID, FREE, PAST_DUE ou CANCELLED. Colonnes : organisation (nom, référence, marché, produit), santé avec son score, puis une colonne par dimension d'état.

## Pas à pas {#steps}

1. Ouvrez Provider 360 dans l'espace Business.
2. Saisissez une partie d'un nom ou d'une référence dans Recherche, ou choisissez un ou plusieurs filtres. Chaque changement ramène à la page 1.
3. Lisez le nombre de résultats sous les filtres.
4. Utilisez Précédent et Suivant pour parcourir des pages de 25 lignes.
5. Sélectionnez le nom d'une organisation pour ouvrir son profil Provider 360.

## Résultat attendu {#result}

Le tableau n'affiche que les organisations qui correspondent à tous vos filtres et que votre affectation couvre. Le nombre correspond aux filtres. Sélectionner un nom ouvre le profil de l'organisation.

## Exemple synthétique {#example}

Synthétique : recherchez ORG-SYN-001 et réglez Abonnement sur PAST_DUE. Le tableau affiche l'organisation synthétique Synthetic Clinic One (ORG-SYN-001, EG, CLINIC) avec sa santé, PAST_DUE sous Abonnement et les autres dimensions. Effacez le filtre pour revoir la liste complète.

## États {#states}

La santé s'affiche comme une étiquette avec un score, ou un tiret s'il n'y a pas de score. UNKNOWN ou ACTIVITY_UNKNOWN signifie que la source n'a pas répondu ; jamais de valeur devinée. La page a ses propres états : chargement, vide (aucune organisation), désactivée (commutateur éteint) et erreur.

## Approbations {#approvals}

Aucune sur cet écran, qui est en lecture seule. Des actions groupées encadrées (attribuer un responsable, ajouter une étiquette, exporter la sélection) existent dans l'API pour les postes autorisés, mais sans bouton sur cette page.

## Erreurs courantes {#errors}

Provider 360 est désactivé : le commutateur d'environnement est à false ; demandez à la personne qui gère l'environnement. Page sans accès : votre poste n'a pas la capacité. Chargement impossible : l'appel API a échoué ; utilisez Réessayer. Une organisation ouverte mais non couverte par votre affectation répond introuvable.

## Dépannage {#troubleshooting}

Une organisation manque : vérifiez le filtre de marché et votre affectation, car la liste est limitée aux marchés et organisations qui vous sont affectés. Beaucoup de lignes indiquent UNKNOWN : la source de facturation ou d'activité n'est pas connectée dans cet environnement. Les filtres semblent ignorés : le serveur les applique quand vous cessez de modifier ; attendez la mise à jour du nombre.

## Annulation et récupération {#undo}

Rien n'est modifié sur cette page, il n'y a donc rien à annuler. Retirez un filtre en choisissant Any ou en vidant la recherche.

## Sécurité {#security}

Le registre n'affiche que des métadonnées opérationnelles : pas de données cliniques, pas de coordonnées, pas de montants financiers. Chaque requête est vérifiée côté serveur par rapport à votre affectation ; masquer une colonne à l'écran n'est jamais le contrôle. Les filtres ne peuvent que restreindre ce que vous pouvez voir. Les consultations du registre sont auditées.

## Articles liés {#related}

Provider 360 (profil complet d'une organisation), Boîte d'approbations, Rapports et exports.

## Glossaire {#glossary}

Référence d'organisation : l'identifiant de l'organisation dans le produit. Santé : indicateur combiné des dimensions d'état. Dimension : un état indépendant, comme l'abonnement ou l'activité.

## Dernière version vérifiée {#verified}

Vérifié sur la version main@60bce35c le 2026-12-17 en lisant la page de la console et son API ; version de l'article 1.0.0. Si la console a changé depuis, fiez-vous à l'écran et signalez l'écart avec le bouton de retour.
