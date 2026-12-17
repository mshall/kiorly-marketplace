# Boîte d'approbations

> Une boîte unique pour les demandes qui exigent une seconde personne.

## Objectif {#purpose}

La boîte rassemble les demandes en attente de plusieurs domaines (indicateurs de fonctionnalité, intégration de partenaires, prix de plans, versions SEO, campagnes, accès temporaire) pour qu'un approbateur ne visite pas chaque console. La décision appelle l'API du domaine concerné.

## À qui s'adresse ce guide {#who}

Les super administrateurs et administrateurs Opérations qui approuvent.

## Autorisations requises {#permissions}

Capacité cc.approvals.read. Chaque ligne exige aussi le droit de décider ce type ; les boutons n'apparaissent que si vous pouvez agir.

## Prérequis {#prerequisites}

MFA récente pour décider.

## Où le trouver {#where}

Entrée Approvals de la barre latérale.

## Chemin de navigation {#navigation}

Approvals, /control-center/approvals.

## Aperçu de l'écran {#screen}

Totaux par type et liste de lignes avec demandeur, type, résumé, ancienneté et boutons d'action.

## Explication des champs {#fields}

Type, demandeur, résumé, date, état, motif (requis pour rejeter certains types).

## Pas à pas {#steps}

1. Ouvrez Approvals.
2. Lisez la ligne et suivez au besoin son lien vers la source.
3. Choisissez Approuver ou Rejeter ; ajoutez un motif si demandé.
4. Confirmez par MFA si besoin.
5. La ligne quitte la file et le domaine source affiche le nouvel état.

## Résultat attendu {#result}

La demande est tranchée une fois, par vous, et auditée.

## Exemple synthétique {#example}

Synthétique : une proposition de prix du plan synthétique Pro faite par A apparaît. B l'approuve ; A ne voit aucun bouton sur sa ligne.

## États {#states}

En attente, approuvée, rejetée, retirée. Le demandeur peut retirer.

## Approbations {#approvals}

L'auto-approbation est bloquée à l'écran et dans l'API. Une autre personne doit décider.

## Erreurs courantes {#errors}

Step-up requis : reconnectez-vous avec MFA. Non autorisé : vous l'avez proposée ou n'avez pas le droit pour ce type.

## Dépannage {#troubleshooting}

Une demande manque : elle est peut-être déjà tranchée, ou votre poste ne couvre pas son type ou marché.

## Annulation et récupération {#undo}

Une décision ne s'annule pas ici ; lancez une nouvelle demande dans le domaine source.

## Sécurité {#security}

La boîte n'affiche que des résumés. Les décisions sont vérifiées côté serveur et auditées.

## Articles liés {#related}

Indicateurs de fonctionnalité, Gestion commerciale, Glossaire.

## Glossaire {#glossary}

Exécutant-contrôleur : l'un propose, l'autre décide.

## Dernière version vérifiée {#verified}

Vérifié sur la version main@60bce35c le 2026-12-17 en lisant la page de la console et son API ; version de l'article 1.0.0. Si la console a changé depuis, fiez-vous à l'écran et signalez l'écart avec le bouton de retour.
