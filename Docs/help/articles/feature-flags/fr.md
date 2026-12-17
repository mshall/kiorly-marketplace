# Indicateurs de fonctionnalité et portes de lancement

> Activez ou désactivez des fonctionnalités en sécurité, avec motif, piste d'audit et seconde personne quand de l'argent est en jeu.

## Objectif {#purpose}

Les indicateurs décident si une fonctionnalité accepte de nouvelles actions. Éteindre un indicateur n'arrête que les nouvelles actions ; les données existantes restent visibles. Onglets : indicateurs, approbations, audit, propagation, portes de lancement.

## À qui s'adresse ce guide {#who}

Les super administrateurs modifient ; Opérations et autres lisent.

## Autorisations requises {#permissions}

Lecture : cc.flags.read. Modification : postes de super administrateur, avec MFA récente.

## Prérequis {#prerequisites}

Un motif pour chaque changement. Pour une porte de lancement : preuve enregistrée (id, approbateur, date, lien du document).

## Où le trouver {#where}

Entrée Feature flags de la barre latérale.

## Chemin de navigation {#navigation}

Feature flags, /flags.

## Aperçu de l'écran {#screen}

Une liste d'indicateurs par portée (global, marché, produit), leur état et responsable ; une boîte de changement ; les onglets approbations, audit, propagation et portes.

## Explication des champs {#fields}

Indicateur, portée, nouvel état, motif (obligatoire), ticket facultatif, expiration ou planification facultative.

## Pas à pas {#steps}

1. Ouvrez Feature flags et trouvez l'indicateur.
2. Choisissez Modifier et le nouvel état.
3. Saisissez le motif et, si utile, un ticket et une expiration.
4. Confirmez par MFA.
5. Si l'indicateur est sur un flux d'argent et la portée globale ou de marché, le changement attend un second super administrateur dans Approvals.
6. Suivez l'onglet Propagation jusqu'à ce que chaque service signale le nouvel état.

## Résultat attendu {#result}

L'indicateur prend le nouvel état et l'audit enregistre qui, quand et pourquoi.

## Exemple synthétique {#example}

Synthétique : éteignez l'indicateur synthétique demo.new-widget pour le marché EG avec le motif 'synthetic drill'. Propagation montre tous les services OFF ; l'audit indique le motif.

## États {#states}

ON, OFF, planifié, en attente d'approbation, expiré. Propagation : en attente, appliqué.

## Approbations {#approvals}

Un indicateur de flux d'argent éteint en portée globale ou marché exige un second super administrateur. Un arrêt d'urgence s'applique aussitôt et est revu sous 24 h. Une porte de lancement exige une preuve enregistrée.

## Erreurs courantes {#errors}

Motif requis. Step-up requis. Pas super administrateur. L'auteur ne peut pas approuver sa demande.

## Dépannage {#troubleshooting}

Un changement semble ignoré : voyez Propagation ; un service ne l'a peut-être pas encore appliqué. Impossible de modifier : vous n'avez que la lecture.

## Annulation et récupération {#undo}

Remettez l'indicateur avec un nouveau changement et motif. Une expiration peut annuler un changement temporaire.

## Sécurité {#security}

Chaque changement est audité avec acteur et motif. Les indicateurs n'accordent aucun accès ; ils activent ou arrêtent des fonctionnalités.

## Articles liés {#related}

Boîte d'approbations, Intégrations de paiement, Glossaire.

## Glossaire {#glossary}

Porte de lancement : preuve qu'une fonctionnalité peut passer en production. Propagation : diffusion d'un changement à tous les services.

## Dernière version vérifiée {#verified}

Vérifié sur la version main@60bce35c le 2026-12-17 en lisant la page de la console et son API ; version de l'article 1.0.0. Si la console a changé depuis, fiez-vous à l'écran et signalez l'écart avec le bouton de retour.
