# Fournisseurs d'identité et connexion du personnel

> Voyez quel fournisseur d'identité connecte le personnel, modifiez sa configuration sous double contrôle et répétez une migration avec des identités synthétiques.

## Objectif {#purpose}

Cette zone montre le mode du fournisseur d'identité (Cognito par défaut, Keycloak pris en charge, sans bascule forcée) et les fournisseurs enregistrés, issus du service d'identité Passport. Elle contient le cycle de configuration, un assistant de migration de répétition et l'état de récupération.

## À qui s'adresse ce guide {#who}

Propriétaires de la plateforme, super administrateurs et Identity Provider Steward. Les super administrateurs de produit n'héritent pas de cet accès.

## Autorisations requises {#permissions}

Capacité cc.identity_providers.read, détenue uniquement par les rôles ci-dessus. Les changements exigent aussi une MFA récente.

## Prérequis {#prerequisites}

Une connexion MFA récente. Pour une répétition de migration : un identifiant d'approbation de confiance de la forme IDPAPR- et la reconnaissance des risques.

## Où le trouver {#where}

Espace Global, Identity providers (groupe Governance).

## Chemin de navigation {#navigation}

Espace Global, Identity providers, onglets Vue d'ensemble, Configuration, Migration, Sécurité.

## Aperçu de l'écran {#screen}

Vue d'ensemble : mode actuel et fournisseurs. Configuration : cycle de changement. Migration : assistant. Sécurité : état de récupération et protections.

## Explication des champs {#fields}

Clé du fournisseur, mode, motif, identifiant d'approbation (IDPAPR-...), reconnaissance des risques. Aucun secret n'est saisi ici.

## Pas à pas {#steps}

1. Ouvrez Identity providers et lisez la vue d'ensemble.
2. Dans Configuration, créez un changement avec un motif. C'est une proposition, pas un interrupteur.
3. Une seconde personne autorisée l'approuve ; toutes deux confirment par MFA.
4. Dans Migration, utilisez uniquement des identités synthétiques : saisissez l'identifiant d'approbation, cochez la reconnaissance des risques et lancez la répétition.
5. Lisez le rapport : les mots de passe ne peuvent pas être transférés et la MFA doit être réenrôlée.

## Résultat attendu {#result}

Un changement de configuration est enregistré comme approuvé et s'applique via le service d'identité. Une répétition indique ce qui serait migré et ce qui ne le serait pas.

## Exemple synthétique {#example}

Synthétique : proposez d'activer le fournisseur Keycloak pour un pool de test avec le motif 'rehearsal'. Le steward approuve. La répétition migre 5 utilisateurs synthétiques et signale 5 réenrôlements MFA.

## États {#states}

Changement : brouillon, en attente, approuvé, rejeté. Migration : répétition seulement. La migration d'utilisateurs réels est bloquée dans cette version.

## Approbations {#approvals}

Exécutant-contrôleur plus step-up. Aucun interrupteur booléen n'applique un changement seul.

## Erreurs courantes {#errors}

Accès refusé : votre rôle n'est pas l'un des trois. Step-up requis : reconnectez-vous avec la MFA. Migration bloquée : seules des identités synthétiques sont acceptées.

## Dépannage {#troubleshooting}

Aucun fournisseur affiché : le service d'identité n'a pas répondu ; réessayez plus tard et prévenez le propriétaire. Boucle de step-up : votre session n'a pas de MFA récente ; déconnectez-vous puis reconnectez-vous.

## Annulation et récupération {#undo}

Un changement s'inverse par un nouveau changement approuvé. Une répétition ne change rien de réel.

## Sécurité {#security}

Aucun secret ni mot de passe n'est affiché. La migration d'utilisateurs réels est bloquée. Chaque action est auditée. L'accès à la documentation n'accorde pas ces droits.

## Articles liés {#related}

Boîte d'approbations, Autorisations effectives, Glossaire.

## Glossaire {#glossary}

Step-up : reconnexion renforcée et récente pour une action sensible. Steward : rôle qui veille aux réglages d'identité.

## Dernière version vérifiée {#verified}

Vérifié sur la version main@60bce35c le 2026-12-17 en lisant la page de la console et son API ; version de l'article 1.0.0. Si la console a changé depuis, fiez-vous à l'écran et signalez l'écart avec le bouton de retour.
