# Intégrations de paiement et webhooks

> Vérifiez que chaque prestataire de paiement est prêt, trouvez l'adresse de webhook à enregistrer et comprenez comment les changements sont approuvés.

## Objectif {#purpose}

Deux écrans couvrent les prestataires de paiement. La vérification de connexion est un contrôle de préparation : chaque prestataire est-il activé, ses secrets sont-ils présents, la vérification de signature du webhook passe-t-elle, et quelle adresse de webhook enregistrer chez le prestataire. Le Payment Control Center gère prestataires, marchés, marchands et routage sous forme de propositions qu'une seconde personne approuve.

## À qui s'adresse ce guide {#who}

Propriétaires de la plateforme et postes Opérations pour la vérification de connexion ; propriétaires, Opérations et Finance pour le Payment Control Center.

## Autorisations requises {#permissions}

Vérification de connexion : capacité cc.payments_connection.read. Payment Control Center : cc.pay_control.read. Approuver un changement exige un super administrateur autre que son auteur. Les rôles des espaces Marketplace et Business ne les détiennent pas par défaut.

## Prérequis {#prerequisites}

Sachez si l'environnement est mock ou réel. En mode mock, la vérification n'appelle aucun prestataire. Les secrets ne se saisissent pas ici ; ils sont dans le coffre et affichés par nom de référence seulement.

## Où le trouver {#where}

Vérification de connexion et Payment Control Center, tous deux dans le groupe Money de l'espace Global.

## Chemin de navigation {#navigation}

Espace Global, Payments connection (/payments-connection) ; espace Global, Payment Control Center (/pay-control) avec onglets Vue d'ensemble, Prestataires, Pays, Marchands, Routage, Opérations financières, Gouvernance.

## Aperçu de l'écran {#screen}

Vérification : un résumé (mode mock ou réel, environnement sandbox ou live, état global, adresse publique de l'API), une carte par prestataire (Paymob, Fawry, InstaPay, passerelle carte) avec état activé, auto-test de signature, état du circuit, références de secrets présentes ou manquantes, adresse de webhook et lieu d'enregistrement ; puis un tableau de réglages. Le Control Center a un onglet par domaine ; Gouvernance liste chaque version de configuration.

## Explication des champs {#fields}

Global : Mock, Ready, Ready with warnings ou Not ready. Référence de secret : nom du secret, nom de variable et présence. Adresse de webhook : à copier dans le tableau de bord du prestataire. Réglages : ordre, frais, 3-D Secure, capture, délai de remboursement, délai d'attente et reprises ; une valeur non fournie par la finance affiche Needs finance input et n'est jamais inventée.

## Pas à pas {#steps}

1. Ouvrez Payments connection et lisez le résumé : mode, environnement, état global.
2. Pour chaque prestataire, vérifiez activé, signature, circuit et secrets. Les secrets manquants sont listés.
3. Copiez l'adresse de webhook et enregistrez-la dans le tableau de bord du prestataire (le lieu est indiqué sur la carte).
4. En environnement réel, choisissez Run live probe : un appel authentifié en lecture seule par prestataire activé.
5. Pour changer prestataires, marchés, marchands ou routage, ouvrez le Payment Control Center, examinez le changement (l'API le valide et montre une simulation de routage), saisissez un motif d'au moins 10 caractères et choisissez Propose for approval.
6. Un autre super administrateur ouvre Gouvernance, lit la différence et approuve ou rejette.

## Résultat attendu {#result}

La vérification affiche Ready (ou les éléments manquants exacts). Une proposition devient une nouvelle version de configuration en attente d'une seconde personne ; après approbation elle est en vigueur et la piste d'audit montre qui a fait quoi.

## Exemple synthétique {#example}

Synthétique : en sandbox, la carte Paymob est activée, la signature passe, une référence de secret manque. Vous ajoutez le secret dans le coffre (hors de cet écran), rechargez, et l'état passe de Not ready à Ready.

## États {#states}

Mode : mock ou réel. Environnement : sandbox ou live. Global : MOCK, OK, WARN, FAIL. Circuit : fermé, ouvert ou semi-ouvert. Version de configuration : PENDING_APPROVAL, APPROVED, ACTIVE, REJECTED, ROLLED_BACK, SUPERSEDED.

## Approbations {#approvals}

Tout changement du Payment Control Center est une proposition ; un super administrateur autre que l'auteur approuve ; l'auteur ne peut pas approuver la sienne. Les réglages se changent par l'API (PUT /admin/payments/settings/{provider}) et chaque changement est audité. Un arrêt d'urgence des nouveaux paiements prend effet aussitôt avec une personne et exige une autre personne pour le lever.

## Erreurs courantes {#errors}

Not ready : un secret manque, l'auto-test de signature échoue ou des problèmes de démarrage sont listés ; corrigez l'élément nommé. Le bouton de sonde live est désactivé en mode mock. Proposition refusée : l'API explique pourquoi ; corrigez le champ. Impossible d'approuver sa propre proposition : demandez à un autre super administrateur.

## Dépannage {#troubleshooting}

Le prestataire dit que le webhook a échoué : comparez l'adresse enregistrée à celle affichée ici et vérifiez la référence du secret de signature. Tout indique Mock en environnement live : l'environnement est encore en mock ; demandez au propriétaire de la plateforme. Un changement ne s'applique pas : il attend encore l'approbation dans Gouvernance.

## Annulation et récupération {#undo}

Une version de configuration peut être annulée : cela crée une NOUVELLE version avec l'ancien contenu et suit la même approbation. Un arrêt d'urgence est levé par une seconde personne. Remboursements, webhooks et rapprochement continuent pendant un arrêt.

## Sécurité {#security}

Les secrets apparaissent par référence uniquement, jamais en valeur. Aucun numéro de carte n'est affiché. Les changements exigent deux personnes différentes et une MFA récente pour l'approbateur. Les réglages du flux d'argent ne sont jamais inventés. Tout est audité.

## Articles liés {#related}

Boîte d'approbations, Indicateurs de fonctionnalité, Glossaire.

## Glossaire {#glossary}

PSP : prestataire de services de paiement. Webhook : appel du prestataire vers Kiorly à propos d'un paiement. Circuit : coupe-circuit qui cesse d'appeler un prestataire en échec répété. Mock : substitut sûr d'un prestataire.

## Dernière version vérifiée {#verified}

Vérifié sur la version main@60bce35c le 2026-12-17 en lisant la page de la console et son API ; version de l'article 1.0.0. Si la console a changé depuis, fiez-vous à l'écran et signalez l'écart avec le bouton de retour.
