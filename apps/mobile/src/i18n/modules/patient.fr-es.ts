// French and Spanish patient app strings (MACHINE_DRAFT, see src/i18n/review-status.json).
// Clinical, consent and financial wording is held back by critical.ts until native review.
import type { en } from "./patient";

export const fr: typeof en = {
  attention: { title: "Requiert votre attention" },
  inbox: {
    title: "Notifications", empty: "Aucune notification pour le moment", emptyHint: "Les mises à jour de rendez-vous, de résultats et de commandes apparaissent ici.", new: "Nouveau", open: "Ouvrir", markRead: "Marquer comme lu", prefs: "Comment nous vous joignons",
    safety: "Des avis urgents de sécurité peuvent tout de même être envoyés.",
    kind: { BOOKING_CONFIRMED: "Rendez-vous confirmé", REMINDER_24H: "Rendez-vous demain", REMINDER_2H: "Rendez-vous bientôt", WAITLIST_OFFER: "Un créneau est disponible", RECORD_SHARED: "Un document a été partagé", FOLLOW_UP_DUE: "Suivi à prévoir", LAB_RESULT_RELEASED: "Un résultat est prêt", PHARMACY_ORDER_READY: "Commande prête", PHARMACY_ORDER_OUT_FOR_DELIVERY: "Commande en cours de livraison", TELEMEDICINE_STARTING: "La consultation vidéo va commencer", OTHER: "Mise à jour" },
    channel: { PUSH: "Notifications de l’application", WHATSAPP: "WhatsApp", SMS: "SMS", EMAIL: "E-mail" },
  },
  insurance: {
    title: "Assurance", disclaimer: "L’ajout d’une carte enregistre ce que vous nous indiquez. Ce n’est ni une confirmation de couverture ni une approbation de l’assureur.", empty: "Aucune assurance ajoutée pour le moment.", primary: "Principale", verified: "Confirmée par l’assureur", notVerified: "Non confirmée par l’assureur",
    add: "Ajouter une assurance", insurer: "Compagnie d’assurance", plan: "Formule (facultatif)", memberNumber: "Numéro d’adhérent (nous conservons les 4 derniers chiffres)", save: "Enregistrer", saved: "Assurance enregistrée", remove: "Supprimer",
    relationship: { SELF: "Moi", SPOUSE: "Conjoint", CHILD: "Enfant", OTHER: "Autre" },
  },
  urgent: { title: "Soins urgents", notDispatch: "La prise de rendez-vous dans cette application n’est pas un service d’urgence et n’envoie pas de secours.", find: "Trouver un médecin ou un cabinet", tele: "Consultation vidéo", maps: "Hôpitaux à proximité (ouvre la carte)", mapsQuery: "hôpital urgences à proximité" },
  surgery: {
    title: "Chirurgie", caseTitle: "Mon dossier chirurgical", offersTitle: "Forfaits de traitement", hint: "Voyez quels chirurgiens vérifiés opèrent dans quels hôpitaux, puis demandez confirmation à l’hôpital.", travelOffers: "Forfaits de voyage médical", chooseProcedure: "Choisir une intervention",
    noProcedures: "Aucune intervention n’est encore publiée.", noCombinations: "Aucun chirurgien et hôpital vérifiés pour cette intervention pour le moment.", indicative: "À titre indicatif : de {{from}} à {{to}}", noPrice: "Aucun prix publié",
    ask: "Demander à l’hôpital", askConfirm: "Envoyer une demande pour {{surgeon}} à {{facility}} ? Ce n’est pas un rendez-vous confirmé.", myRequests: "Mes demandes", noRequests: "Vous n’avez aucune demande.", notConfirmed: "Une demande n’est confirmée que lorsque l’hôpital l’accepte.",
    confirm: "Confirmer", sent: "Terminé", emergency: "En cas d’urgence, appelez immédiatement le numéro d’urgence local.", journey: "Étape", readiness: "Aptitude médicale", consent: "Consentement clinique enregistré", yes: "Oui", no: "Non",
    quotations: "Devis", noQuotes: "Aucun devis pour le moment.", accept: "Accepter le devis", acceptConfirm: "En acceptant, vous approuvez le prix et les conditions. Cela ne confirme pas que vous êtes médicalement apte.", decline: "Refuser", declineConfirm: "Refuser ce devis ?",
    travel: "Voyage", complication: "Signaler un problème après l’opération", complicationConfirm: "Cela alerte l’équipe soignante. En cas d’urgence, appelez plutôt le numéro d’urgence.", quoteNotConsent: "Un devis ou un paiement ne vaut ni consentement médical ni autorisation médicale.",
    offersHint: "Forfaits proposés par des sociétés de tourisme médical vérifiées. La société est responsable du voyage et du séjour.", tab: { packages: "Forfaits", requests: "Mes demandes" }, country: "Code de votre pays (2 lettres)", noPackages: "Aucun forfait n’est encore publié.",
    validTo: "Prix valable jusqu’au {{date}}", included: "Inclus : {{list}}", excluded: "Non inclus : {{list}}", cancellation: "Annulation : {{terms}}", refund: "Remboursements : {{terms}}", askOffer: "Demander une offre", askOfferConfirm: "Envoyer votre demande à {{company}} ?",
    disclosure: "Des sociétés différentes peuvent proposer le même chirurgien et le même hôpital à des prix différents.", coordination: "La société demande votre autorisation pour solliciter : {{service}}", agree: "Autoriser", agreeConfirm: "Le prestataire pourra voir cette demande.",
    withdraw: "Retirer la demande", acceptNote: "En acceptant, vous ouvrez votre dossier chirurgical. L’hôpital doit encore confirmer.", docs: { share: "Partager un document", stop: "Arrêter le partage", consent: "Partager ce document avec cette société pendant 90 jours ?", none: "Importez d’abord un document dans Dossier." },
    status: { PENDING: "Pas encore évalué", REQUESTED: "En attente de l’hôpital", ACCEPTED: "Accepté", DECLINED: "Refusé", OPEN: "Envoyé", QUOTED: "Devis reçu", ISSUED: "Proposé", REJECTED: "Refusé", CANCELLED: "Retiré", EXPIRED: "Expiré" },
    kind: { PROCEDURE: "Intervention", DIAGNOSTICS: "Examens", HOSPITAL_STAY: "Séjour à l’hôpital", AIRPORT_RECEPTION: "Accueil à l’aéroport", ACCOMMODATION: "Hébergement", TRANSPORT: "Transport", INTERPRETER: "Interprète", COMPANION: "Accompagnant", COORDINATOR: "Coordinateur", RECOVERY: "Convalescence", RETURN_JOURNEY: "Voyage retour", POST_RETURN: "Après le retour", OTHER: "Autre" },
    error: { COMBINATION_NOT_ELIGIBLE: "Ce chirurgien ne peut plus être réservé dans cet hôpital." },
  },
};

export const es: typeof en = {
  attention: { title: "Requiere su atención" },
  inbox: {
    title: "Notificaciones", empty: "Aún no hay notificaciones", emptyHint: "Aquí aparecen las novedades de sus citas, resultados y pedidos.", new: "Nuevo", open: "Abrir", markRead: "Marcar como leído", prefs: "Cómo nos ponemos en contacto con usted",
    safety: "Aun así, se pueden enviar avisos urgentes de seguridad.",
    kind: { BOOKING_CONFIRMED: "Cita confirmada", REMINDER_24H: "Cita mañana", REMINDER_2H: "Cita próxima", WAITLIST_OFFER: "Hay un horario disponible", RECORD_SHARED: "Se compartió un documento", FOLLOW_UP_DUE: "Toca el seguimiento", LAB_RESULT_RELEASED: "Hay un resultado listo", PHARMACY_ORDER_READY: "Pedido listo", PHARMACY_ORDER_OUT_FOR_DELIVERY: "Pedido en camino", TELEMEDICINE_STARTING: "La videoconsulta va a comenzar", OTHER: "Novedad" },
    channel: { PUSH: "Notificaciones de la aplicación", WHATSAPP: "WhatsApp", SMS: "Mensaje de texto", EMAIL: "Correo electrónico" },
  },
  insurance: {
    title: "Seguro", disclaimer: "Añadir una tarjeta registra lo que usted nos indica. No es una confirmación de cobertura ni una aprobación de la aseguradora.", empty: "Aún no ha añadido ningún seguro.", primary: "Principal", verified: "Confirmado por la aseguradora", notVerified: "No confirmado por la aseguradora",
    add: "Añadir un seguro", insurer: "Compañía de seguros", plan: "Plan (opcional)", memberNumber: "Número de afiliado (conservamos los últimos 4 dígitos)", save: "Guardar", saved: "Seguro guardado", remove: "Quitar",
    relationship: { SELF: "Yo", SPOUSE: "Cónyuge", CHILD: "Hijo o hija", OTHER: "Otro" },
  },
  urgent: { title: "Atención urgente", notDispatch: "Reservar en esta aplicación no es un servicio de emergencias y no envía ayuda.", find: "Buscar un médico o consultorio", tele: "Videoconsulta", maps: "Hospitales cercanos (abre el mapa)", mapsQuery: "hospital de urgencias cerca de mí" },
  surgery: {
    title: "Cirugía", caseTitle: "Mi caso quirúrgico", offersTitle: "Paquetes de tratamiento", hint: "Vea qué cirujanos verificados operan en qué hospitales y luego pida al hospital que lo confirme.", travelOffers: "Paquetes de viaje médico", chooseProcedure: "Elegir un procedimiento",
    noProcedures: "Aún no hay procedimientos publicados.", noCombinations: "Aún no hay un cirujano y un hospital verificados para este procedimiento.", indicative: "Solo orientativo: de {{from}} a {{to}}", noPrice: "No hay precio publicado",
    ask: "Preguntar al hospital", askConfirm: "¿Enviar una solicitud para {{surgeon}} en {{facility}}? No es una reserva confirmada.", myRequests: "Mis solicitudes", noRequests: "No tiene solicitudes.", notConfirmed: "Una solicitud solo se confirma cuando el hospital la acepta.",
    confirm: "Confirmar", sent: "Listo", emergency: "Si es una emergencia, llame ahora al número de emergencias local.", journey: "Etapa", readiness: "Aptitud médica", consent: "Consentimiento clínico registrado", yes: "Sí", no: "No",
    quotations: "Presupuestos", noQuotes: "Aún no hay presupuesto.", accept: "Aceptar el presupuesto", acceptConfirm: "Al aceptar, usted acepta el precio y las condiciones. No confirma que esté médicamente apto.", decline: "Rechazar", declineConfirm: "¿Rechazar este presupuesto?",
    travel: "Viaje", complication: "Informar de un problema tras la cirugía", complicationConfirm: "Esto avisa al equipo de atención. En una emergencia, llame mejor al número de emergencias.", quoteNotConsent: "Un presupuesto o un pago no es un consentimiento médico ni una autorización médica.",
    offersHint: "Paquetes que ofrecen empresas de turismo médico verificadas. La empresa es responsable del viaje y de la estancia.", tab: { packages: "Paquetes", requests: "Mis solicitudes" }, country: "Código de su país (2 letras)", noPackages: "Aún no hay paquetes publicados.",
    validTo: "Precio válido hasta el {{date}}", included: "Incluye: {{list}}", excluded: "No incluye: {{list}}", cancellation: "Cancelación: {{terms}}", refund: "Reembolsos: {{terms}}", askOffer: "Pedir una oferta", askOfferConfirm: "¿Enviar su solicitud a {{company}}?",
    disclosure: "Empresas distintas pueden ofrecer el mismo cirujano y el mismo hospital a precios diferentes.", coordination: "La empresa pide su permiso para solicitar: {{service}}", agree: "Permitir", agreeConfirm: "El prestador podrá ver esta solicitud.",
    withdraw: "Retirar la solicitud", acceptNote: "Al aceptar se abre su caso quirúrgico. El hospital aún tiene que confirmar.", docs: { share: "Compartir un documento", stop: "Dejar de compartir", consent: "¿Compartir este documento con esta empresa durante 90 días?", none: "Primero suba un documento en Historia clínica." },
    status: { PENDING: "Aún sin evaluar", REQUESTED: "Esperando al hospital", ACCEPTED: "Aceptada", DECLINED: "Rechazada", OPEN: "Enviada", QUOTED: "Presupuesto recibido", ISSUED: "Ofrecida", REJECTED: "Rechazada", CANCELLED: "Retirada", EXPIRED: "Vencida" },
    kind: { PROCEDURE: "Procedimiento", DIAGNOSTICS: "Pruebas", HOSPITAL_STAY: "Estancia hospitalaria", AIRPORT_RECEPTION: "Recepción en el aeropuerto", ACCOMMODATION: "Alojamiento", TRANSPORT: "Transporte", INTERPRETER: "Intérprete", COMPANION: "Acompañante", COORDINATOR: "Coordinador", RECOVERY: "Recuperación", RETURN_JOURNEY: "Viaje de regreso", POST_RETURN: "Después del regreso", OTHER: "Otro" },
    error: { COMBINATION_NOT_ELIGIBLE: "Este cirujano ya no se puede reservar en este hospital." },
  },
};
