# Provider 360

> Le profil d'une organisation de prestataire : dimensions d'état, activité et les onglets que vos autorisations permettent.

## Objectif {#purpose}

Provider 360 rassemble ce que le Control Center sait d'une organisation de prestataire : santé, dimensions d'état indépendantes, dernière connexion comparée au dernier usage significatif, et d'autres onglets. Il permet de juger une organisation au même endroit sans ouvrir plusieurs consoles.

## À qui s'adresse ce guide {#who}

Les postes Succès client, Ventes, Opérations, Finance, Juridique et Support de l'espace Business, et les propriétaires de la plateforme.

## Autorisations requises {#permissions}

Capacité : ouvrir le registre des prestataires (cc.provider_registry.read). Certains onglets exigent plus : Acquisition pour les postes CRM, Commercial pour les postes commerciaux, Conformité pour les postes de conformité. L'API retire de la réponse les données d'un onglet que vous ne pouvez pas voir ; l'écran ne liste alors que vos onglets.

## Prérequis {#prerequisites}

Le commutateur Provider 360 est activé (CONTROL_CENTER_PROVIDER_360_ENABLED) et l'organisation fait partie de votre affectation (marchés et organisations).

## Où le trouver {#where}

Depuis le registre des prestataires, sélectionnez le nom d'une organisation. L'adresse a la forme /control-center/providers/ suivie de la référence de l'organisation.

## Chemin de navigation {#navigation}

Espace Business, Provider 360, sélectionnez une organisation.

## Aperçu de l'écran {#screen}

Un lien de retour au registre, le nom de l'organisation, une ligne santé et score, marché et produit, une rangée d'onglets et le contenu de l'onglet choisi. Onglets toujours présents : Vue d'ensemble, Intégration, Activité, Marketplace, Adoption, Support. Ajoutés selon vos droits : Acquisition, Commercial, Conformité.

## Explication des champs {#fields}

La vue d'ensemble liste les états d'acquisition, d'intégration, de préparation commerciale, d'abonnement, d'activité, de marketplace et de conformité, et la source du chiffre de santé. L'activité montre la dernière connexion et le dernier usage significatif, chacun avec un état, une date et sa source. Les autres onglets affichent sous forme de texte formaté les données renvoyées par l'API ; ce ne sont pas encore des écrans conçus. Commercial ajoute un bloc de revenus quand la tranche revenus est activée.

## Pas à pas {#steps}

1. Ouvrez le registre des prestataires et sélectionnez une organisation.
2. Lisez la ligne de santé et les états de la vue d'ensemble.
3. Ouvrez l'onglet Activité. Comparez la dernière connexion au dernier usage significatif : on peut se connecter sans travailler vraiment.
4. Ouvrez tout autre onglet utile. Un onglet que vous n'avez pas n'apparaît simplement pas.
5. Utilisez le lien de retour pour revenir au registre.

## Résultat attendu {#result}

Vous voyez le profil de l'organisation avec uniquement les onglets que vos capacités permettent. Les états sans source indiquent UNKNOWN ou ACTIVITY_UNKNOWN plutôt qu'une supposition.

## Exemple synthétique {#example}

Synthétique : ouvrez ORG-SYN-001. La vue d'ensemble indique abonnement PAST_DUE et activité STALE. L'onglet Activité montre une dernière connexion à une date synthétique récente et un dernier usage significatif en ACTIVITY_UNKNOWN car aucune source d'activité n'est connectée dans cet environnement.

## États {#states}

Santé : une étiquette et un score ou un tiret. Les états d'activité viennent de la source d'activité ; ACTIVITY_UNKNOWN signifie source absente. Un onglet dont les données sont retenues explique qu'elles ne sont pas disponibles pour votre poste. Un repère clinique indique que les données cliniques sont refusées : Provider 360 n'affiche jamais de dossier clinique.

## Approbations {#approvals}

Aucune. Provider 360 est ici en lecture seule. Les changements d'abonnement ou de conditions commerciales se font dans la gestion commerciale et les offres, avec leurs propres approbations.

## Erreurs courantes {#errors}

Provider 360 est désactivé : le commutateur d'environnement est à false. Introuvable : l'organisation n'existe pas ou votre affectation ne la couvre pas (volontairement identique). Chargement impossible : utilisez Réessayer. Message d'onglet refusé : votre poste n'a pas la capacité de cet onglet.

## Dépannage {#troubleshooting}

Un onglet attendu manque : cela dépend de votre capacité, pas de l'écran ; demandez à votre administrateur de revoir vos accès. Les chiffres diffèrent de la facturation : l'onglet Commercial lit des projections de facturation ; une projection absente indique UNKNOWN. La page est lente : le profil rassemble plusieurs sources ; réessayez une fois, puis signalez avec le bouton de retour.

## Annulation et récupération {#undo}

Rien n'est modifié ici. Quitter la page ne change rien.

## Sécurité {#security}

Métadonnées opérationnelles uniquement. Les données cliniques ne sont jamais chargées. L'API retire la charge des onglets que votre poste ne peut pas voir ; masquer un onglet à l'écran n'est donc pas le contrôle. Les organisations hors périmètre répondent introuvable. L'accès est audité.

## Articles liés {#related}

Registre des prestataires, Glossaire.

## Glossaire {#glossary}

Dernière connexion : dernière ouverture de session des utilisateurs de l'organisation, selon la source d'identité. Dernier usage significatif : dernier vrai événement produit, signal plus strict qu'une connexion. ACTIVITY_UNKNOWN : aucune source d'activité n'a répondu.

## Dernière version vérifiée {#verified}

Vérifié sur la version main@60bce35c le 2026-12-17 en lisant la page de la console et son API ; version de l'article 1.0.0. Si la console a changé depuis, fiez-vous à l'écran et signalez l'écart avec le bouton de retour.
