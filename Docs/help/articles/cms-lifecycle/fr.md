# Hub de contenu et cycle de publication du CMS

> Comment une page de contenu public passe de brouillon à publiée et revient, avec deux personnes.

## Objectif {#purpose}

Le hub de contenu est l'endroit unique pour le contenu public marketplace et business. Il renvoie vers les outils SEO, Plans et pages d'accueil et exécute un seul flux de publication : brouillon, contrôle, aperçu, relecture, approbation, planification, publication, vérification et restauration d'une version antérieure.

## À qui s'adresse ce guide {#who}

Les postes Marketing, Croissance, Juridique et super administrateur. Chaque surface (Marketplace, Business, Gouvernance partagée) est limitée à ses propres postes.

## Autorisations requises {#permissions}

Lecture : cc.content.read. Modifier, valider, prévisualiser, soumettre, planifier et retirer exigent un poste d'écriture. Approuver, rejeter, publier, vérifier et restaurer exigent un poste d'approbation (juridique ou super administrateur de la surface). Les éditeurs marketplace ne changent pas le contenu Business et inversement ; la surface partagée est réservée aux postes juridiques et d'urgence.

## Prérequis {#prerequisites}

Le commutateur de publication CMS est activé (CONTROL_CENTER_CMS_PUBLISH_ENABLED). Le texte est saisi en anglais et en arabe.

## Où le trouver {#where}

Barre latérale : Content (Gouvernance), Contenu marketplace ou Contenu business selon votre espace.

## Chemin de navigation {#navigation}

Espace de travail, entrée Content, puis le panneau Constructeur de pages.

## Aperçu de l'écran {#screen}

Liens du hub (SEO, Plans, Pages d'accueil, SEO croissance, chacun affiché seulement si vous pouvez l'ouvrir), le panneau de publication avec la chaîne d'états et les compteurs, un résumé des opérations de contenu, le constructeur de pages avec la liste des documents et le panneau de médiathèque.

## Explication des champs {#fields}

Slug (adresse du document), titre en anglais et en arabe, onglet de langue, blocs (éléments contraints ; ni scripts ni HTML risqué), motif et heure de planification. Les types de contenu sont des modèles contraints : page marketplace, page business, FAQ, bannière, annonce, texte juridique.

## Pas à pas {#steps}

1. Ouvrez Content et choisissez Créer après avoir saisi un slug et les deux titres.
2. Construisez la page avec des blocs, en anglais et en arabe.
3. Choisissez validate puis preview et lisez l'aperçu.
4. Choisissez submit pour relecture.
5. Un autre approbateur choisit approve (ou reject avec une note).
6. Facultatif : choisissez une heure et schedule ; sinon l'approbateur choisit publish.
7. Choisissez verify après publication pour confirmer que la sortie préparée est en ligne.

## Résultat attendu {#result}

Le document passe par DRAFT, VALIDATED, PREVIEWED, IN_REVIEW, APPROVED, SCHEDULED, PUBLISHED et VERIFIED. Les compteurs du panneau suivent. Les versions antérieures restent dans l'historique.

## Exemple synthétique {#example}

Synthétique : créez le document faq-synthetic-001 intitulé Synthetic FAQ, ajoutez un bloc de texte dans chaque langue, validez, prévisualisez, soumettez. Un second approbateur synthétique approuve et publie ; le compteur PUBLISHED augmente de un.

## États {#states}

DRAFT, VALIDATED, PREVIEWED, IN_REVIEW, APPROVED, SCHEDULED, PUBLISHED, VERIFIED, et les états latéraux REJECTED, WITHDRAWN et SUPERSEDED (ancienne version publiée remplacée par une plus récente).

## Approbations {#approvals}

Exécutant-contrôleur : l'auteur soumet, un autre approbateur décide. Le texte juridique et la surface partagée ne sont approuvés que par des postes juridiques ou d'urgence.

## Erreurs courantes {#errors}

La publication CMS est désactivée : commutateur à false. FORBIDDEN_SURFACE ou FORBIDDEN_SCOPE : le document est sur une surface ou un marché que votre poste ne couvre pas. PUBLISH_AT_REQUIRED : choisissez une heure avant de planifier. Un échec de validation indique le bloc ou le champ à corriger.

## Dépannage {#troubleshooting}

Des boutons attendus manquent : vous avez un poste d'écriture sans poste d'approbation, ou l'inverse. Un lien du hub manque : vous ne pouvez pas ouvrir cet outil. Compteurs indisponibles : la source du résumé n'a pas répondu ; rechargez une fois.

## Annulation et récupération {#undo}

Retirez un document pas encore publié. Pour revenir en arrière après publication, restaurez une version antérieure : cela crée un nouveau brouillon avec ce contenu et conserve tout l'historique, puis repassez par la relecture.

## Sécurité {#security}

Aucune pièce jointe clinique n'est acceptée comme média public. Seuls des blocs contraints sont autorisés. Les articles d'aide administrative ne sont jamais lus par le CMS public et ne peuvent pas y être publiés. Chaque étape est auditée.

## Articles liés {#related}

Boîte d'approbations, Glossaire, Utiliser le centre d'aide.

## Glossaire {#glossary}

Surface : Marketplace, Business ou Gouvernance partagée. Préparation (staging) : la sortie publique préparée d'un document publié. Restauration : nouveau brouillon à partir d'une ancienne version.

## Dernière version vérifiée {#verified}

Vérifié sur la version main@60bce35c le 2026-12-17 en lisant la page de la console et son API ; version de l'article 1.0.0. Si la console a changé depuis, fiez-vous à l'écran et signalez l'écart avec le bouton de retour.
