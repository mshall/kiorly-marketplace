// V7-B Personal Health Organizer + My Doctors strings (namespace `organizer`). Same copy as the web catalogue. fr and es are MACHINE_DRAFT pending native review.
import type { en } from "./organizer";
export const fr: typeof en = {
  "organizer": {
    "title": "Mon organiseur de santé",
    "hint": "Gardez vos rapports, médecins et rendez-vous au même endroit privé. Aucun médecin, paiement ni position requis.",
    "tab": {
      "docs": "Documents",
      "doctors": "Mes médecins",
      "appts": "Rendez-vous"
    },
    "empty": {
      "title": "Commencez par ce que vous avez",
      "hint": "Ajoutez un rapport, enregistrez votre médecin ou notez votre prochain rendez-vous. Vous seul pouvez le voir.",
      "addDoc": "Ajouter un document",
      "addDoctor": "Enregistrer un médecin",
      "addAppt": "Ajouter un rendez-vous"
    },
    "search": "Rechercher dans mes documents",
    "filter": {
      "person": "Personne",
      "category": "Catégorie",
      "doctor": "Médecin",
      "all": "Tout",
      "archived": "Afficher les archives"
    },
    "self": "Moi",
    "none": "Aucun",
    "cat": {
      "EXTERNAL_REPORT": "Rapport externe",
      "LAB_RESULT": "Résultat de laboratoire",
      "PRESCRIPTION_IMAGE": "Image d’ordonnance",
      "IMAGING_REPORT": "Compte rendu d’imagerie",
      "INSURANCE_CARD": "Carte d’assurance",
      "PERSONAL_NOTE": "Note personnelle",
      "MEDICATION_LIST": "Ma liste de médicaments",
      "FAMILY_DOCUMENT": "Document familial",
      "OTHER": "Autre"
    },
    "origin": {
      "PATIENT_ENTERED": "Saisi par vous",
      "IMPORTED": "Importé",
      "PROVIDER_ISSUED": "Émis par un prestataire",
      "CORRECTED": "Dossier corrigé"
    },
    "verify": {
      "UNVERIFIED": "Non vérifié",
      "VERIFIED_BY_PROVIDER": "Vérifié par le prestataire"
    },
    "uploadedBy": {
      "OTHER": "Ajouté par quelqu’un d’autre"
    },
    "status": {
      "QUARANTINED": "Bloqué pour sécurité",
      "UNDER_REVIEW": "En cours de revue : mauvaise personne ?",
      "ARCHIVED": "Archivé"
    },
    "quarantine": {
      "ACTIVE_CONTENT": "Ce PDF contient du contenu actif et n’a pas été conservé.",
      "MIME_MISMATCH": "Le fichier ne correspond pas à son type et n’a pas été conservé."
    },
    "add": {
      "title": "Ajouter à mon organiseur",
      "file": "Fichier (PDF, JPEG ou PNG, 5 Mo max)",
      "text": "Texte",
      "titleField": "Titre",
      "category": "Catégorie",
      "date": "Date du document",
      "person": "Pour",
      "doctor": "Médecin (facultatif)",
      "tags": "Étiquettes, séparées par des virgules",
      "note": "Note privée (vous seul)",
      "source": "Provenance",
      "src": {
        "PATIENT_ENTERED": "Je le saisis",
        "IMPORTED": "Je l’ai reçu d’ailleurs"
      },
      "save": "Enregistrer",
      "cancel": "Annuler",
      "saving": "Enregistrement…",
      "saved": "Enregistré. Aucun prestataire ne l’a vérifié.",
      "needTitle": "Ajoutez un titre",
      "needFile": "Choisissez un fichier",
      "tooBig": "Le fichier dépasse 5 Mo",
      "badType": "Fichiers PDF, JPEG et PNG uniquement",
      "retry": "Connexion perdue. Votre envoi est conservé : touchez pour reprendre.",
      "resume": "Reprendre l’envoi",
      "progress": "Envoi {{done}} sur {{total}}"
    },
    "item": {
      "preview": "Aperçu",
      "edit": "Modifier",
      "archive": "Archiver",
      "restore": "Restaurer",
      "delete": "Supprimer",
      "wrong": "Mauvaise personne",
      "version": "Version {{n}}",
      "newVersion": "Ajouter une nouvelle version",
      "deleteTitle": "Supprimer cet élément ?",
      "deleteBody": "Le fichier et ses notes sont retirés de Kiorly. Action irréversible.",
      "cantDelete": "Un original de prestataire ne peut pas être supprimé ; vous pouvez l’archiver.",
      "close": "Fermer",
      "wrongTitle": "Est-ce la mauvaise personne ?",
      "wrongBody": "L’élément est masqué et personne ne peut l’ouvrir tant que vous n’avez pas décidé.",
      "reassign": "Déplacer vers une autre personne",
      "keep": "C’est correct, le conserver",
      "protected": "Aperçu protégé : non conservé dans l’historique du navigateur."
    },
    "export": "Exporter mes données",
    "exported": "Export téléchargé",
    "errors": {
      "generic": "Une erreur est survenue. Rien n’est perdu, réessayez.",
      "offline": "Vous êtes hors ligne. Vos changements n’ont pas été envoyés.",
      "forbidden": "Vous ne pouvez pas gérer cette personne."
    },
    "doc": {
      "add": "Enregistrer un médecin",
      "name": "Nom",
      "kindLabel": "Type",
      "kind": {
        "PRACTITIONER": "Praticien",
        "FACILITY": "Établissement"
      },
      "specialty": "Spécialité (facultatif)",
      "phone": "Téléphone (facultatif)",
      "address": "Adresse (facultatif)",
      "note": "Note privée",
      "emptyTitle": "Aucun médecin enregistré",
      "emptyHint": "Enregistrez les médecins que vous consultez. Cette liste est privée : jamais publiée ni utilisée pour vous contacter.",
      "duplicates": "Ces contacts semblent identiques. Les fusionner ? Vous pourrez annuler.",
      "merge": "Fusionner dans le premier",
      "unmerge": "Annuler la fusion",
      "merged": "Fusionné",
      "docs": "{{n}} documents",
      "delete": "Supprimer le contact",
      "archive": "Archiver"
    },
    "conn": {
      "SAVED_PRIVATELY": "Enregistré en privé",
      "CONNECTION_REQUESTED": "Connexion demandée",
      "VERIFIED_CONNECTION": "Connexion vérifiée",
      "explain": {
        "SAVED_PRIVATELY": "Vous seul voyez ce contact. Le médecin n’en sait rien.",
        "CONNECTION_REQUESTED": "Vous avez demandé à ce prestataire de se connecter. Il ne voit rien de votre historique tant que vous ne partagez rien.",
        "VERIFIED_CONNECTION": "Le prestataire a confirmé la connexion. Votre historique privé reste à vous seul."
      },
      "request": "Demander une connexion",
      "providerCode": "Code du prestataire (sur sa page Kiorly)",
      "send": "Envoyer la demande",
      "reverse": "Annuler ce lien",
      "reversed": "Lien annulé. Votre historique est conservé.",
      "requested": "Demande envoyée."
    },
    "appt": {
      "add": "Ajouter un rendez-vous",
      "title": "De quoi s’agit-il ?",
      "starts": "Date et heure",
      "place": "Lieu (facultatif)",
      "note": "Note privée",
      "badge": "Votre propre saisie, pas une réservation",
      "explain": "C’est un rappel que vous avez écrit. Ce n’est pas une réservation auprès d’un prestataire et personne n’a été prévenu.",
      "cancel": "Annuler le rendez-vous",
      "done": "Marquer comme fait",
      "emptyTitle": "Aucun rendez-vous",
      "emptyHint": "Notez vos visites prévues, même avec des médecins absents de Kiorly.",
      "status": {
        "PLANNED": "Prévu",
        "CANCELLED": "Annulé",
        "DONE": "Fait"
      }
    },
    "disabled": "L’organiseur n’est pas encore disponible dans cet environnement."
  }
};
export const es: typeof en = {
  "organizer": {
    "title": "Mi organizador de salud",
    "hint": "Guarde sus informes, médicos y citas en un solo lugar privado. No hace falta médico, pago ni ubicación.",
    "tab": {
      "docs": "Documentos",
      "doctors": "Mis médicos",
      "appts": "Citas"
    },
    "empty": {
      "title": "Empiece por lo que tiene",
      "hint": "Añada un informe, guarde a su médico o anote su próxima cita. Solo usted lo ve.",
      "addDoc": "Añadir un documento",
      "addDoctor": "Guardar un médico",
      "addAppt": "Añadir una cita"
    },
    "search": "Buscar en mis documentos",
    "filter": {
      "person": "Persona",
      "category": "Categoría",
      "doctor": "Médico",
      "all": "Todo",
      "archived": "Mostrar archivados"
    },
    "self": "Yo",
    "none": "Ninguno",
    "cat": {
      "EXTERNAL_REPORT": "Informe externo",
      "LAB_RESULT": "Resultado de laboratorio",
      "PRESCRIPTION_IMAGE": "Imagen de receta",
      "IMAGING_REPORT": "Informe de imagen",
      "INSURANCE_CARD": "Tarjeta de seguro",
      "PERSONAL_NOTE": "Nota personal",
      "MEDICATION_LIST": "Mi lista de medicamentos",
      "FAMILY_DOCUMENT": "Documento familiar",
      "OTHER": "Otro"
    },
    "origin": {
      "PATIENT_ENTERED": "Introducido por usted",
      "IMPORTED": "Importado",
      "PROVIDER_ISSUED": "Emitido por un proveedor",
      "CORRECTED": "Registro corregido"
    },
    "verify": {
      "UNVERIFIED": "Sin verificar",
      "VERIFIED_BY_PROVIDER": "Verificado por el proveedor"
    },
    "uploadedBy": {
      "OTHER": "Subido por otra persona"
    },
    "status": {
      "QUARANTINED": "Bloqueado por seguridad",
      "UNDER_REVIEW": "En revisión: ¿persona equivocada?",
      "ARCHIVED": "Archivado"
    },
    "quarantine": {
      "ACTIVE_CONTENT": "Este PDF contiene contenido activo y no se guardó.",
      "MIME_MISMATCH": "El archivo no coincide con su tipo y no se guardó."
    },
    "add": {
      "title": "Añadir a mi organizador",
      "file": "Archivo (PDF, JPEG o PNG, máx. 5 MB)",
      "text": "Texto",
      "titleField": "Título",
      "category": "Categoría",
      "date": "Fecha del documento",
      "person": "Es para",
      "doctor": "Médico (opcional)",
      "tags": "Etiquetas separadas por comas",
      "note": "Nota privada (solo usted)",
      "source": "Origen",
      "src": {
        "PATIENT_ENTERED": "Lo introduzco yo",
        "IMPORTED": "Lo recibí de otro sitio"
      },
      "save": "Guardar",
      "cancel": "Cancelar",
      "saving": "Guardando…",
      "saved": "Guardado. Ningún proveedor lo ha verificado.",
      "needTitle": "Añada un título",
      "needFile": "Elija un archivo",
      "tooBig": "El archivo supera 5 MB",
      "badType": "Solo archivos PDF, JPEG y PNG",
      "retry": "Conexión perdida. Su subida se conserva: toque para reanudar.",
      "resume": "Reanudar subida",
      "progress": "Subiendo {{done}} de {{total}}"
    },
    "item": {
      "preview": "Vista previa",
      "edit": "Editar",
      "archive": "Archivar",
      "restore": "Restaurar",
      "delete": "Eliminar",
      "wrong": "Persona equivocada",
      "version": "Versión {{n}}",
      "newVersion": "Añadir una nueva versión",
      "deleteTitle": "¿Eliminar este elemento?",
      "deleteBody": "El archivo y sus notas se eliminan de Kiorly. No se puede deshacer.",
      "cantDelete": "Un original de proveedor no se puede eliminar; puede archivarlo.",
      "close": "Cerrar",
      "wrongTitle": "¿Es la persona equivocada?",
      "wrongBody": "El elemento se oculta y nadie puede abrirlo hasta que decida.",
      "reassign": "Mover a otra persona",
      "keep": "Es correcto, conservarlo",
      "protected": "Vista previa protegida: no se guarda en el historial del navegador."
    },
    "export": "Exportar mis datos",
    "exported": "Exportación descargada",
    "errors": {
      "generic": "Algo salió mal. No se perdió nada; inténtelo de nuevo.",
      "offline": "Sin conexión. Sus cambios no se enviaron.",
      "forbidden": "No puede gestionar a esta persona."
    },
    "doc": {
      "add": "Guardar un médico",
      "name": "Nombre",
      "kindLabel": "Tipo",
      "kind": {
        "PRACTITIONER": "Profesional",
        "FACILITY": "Centro"
      },
      "specialty": "Especialidad (opcional)",
      "phone": "Teléfono (opcional)",
      "address": "Dirección (opcional)",
      "note": "Nota privada",
      "emptyTitle": "Aún no hay médicos guardados",
      "emptyHint": "Guarde a los médicos que visita. La lista es privada: nunca se publica ni se usa para contactarle.",
      "duplicates": "Parecen el mismo contacto. ¿Fusionarlos? Podrá deshacerlo.",
      "merge": "Fusionar en el primero",
      "unmerge": "Deshacer fusión",
      "merged": "Fusionado",
      "docs": "{{n}} documentos",
      "delete": "Eliminar contacto",
      "archive": "Archivar"
    },
    "conn": {
      "SAVED_PRIVATELY": "Guardado en privado",
      "CONNECTION_REQUESTED": "Conexión solicitada",
      "VERIFIED_CONNECTION": "Conexión verificada",
      "explain": {
        "SAVED_PRIVATELY": "Solo usted ve este contacto. El médico no lo sabe.",
        "CONNECTION_REQUESTED": "Pidió a este proveedor conectarse. No ve nada de su historial hasta que comparta algo.",
        "VERIFIED_CONNECTION": "El proveedor confirmó la conexión. Su historial privado sigue siendo solo suyo."
      },
      "request": "Solicitar conexión",
      "providerCode": "Código del proveedor (en su página de Kiorly)",
      "send": "Enviar solicitud",
      "reverse": "Deshacer este vínculo",
      "reversed": "Vínculo deshecho. Su historial se conserva.",
      "requested": "Solicitud enviada."
    },
    "appt": {
      "add": "Añadir una cita",
      "title": "¿Qué es?",
      "starts": "Fecha y hora",
      "place": "Lugar (opcional)",
      "note": "Nota privada",
      "badge": "Su propia anotación, no una reserva",
      "explain": "Es un recordatorio que usted escribió. No es una reserva con un proveedor y nadie fue avisado.",
      "cancel": "Cancelar cita",
      "done": "Marcar como hecha",
      "emptyTitle": "Aún no hay citas",
      "emptyHint": "Anote las visitas que planea, incluso con médicos que no están en Kiorly.",
      "status": {
        "PLANNED": "Prevista",
        "CANCELLED": "Cancelada",
        "DONE": "Hecha"
      }
    },
    "disabled": "El organizador aún no está disponible en este entorno."
  }
};
