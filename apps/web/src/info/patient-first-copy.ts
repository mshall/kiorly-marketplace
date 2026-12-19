// V7-H s11: French and Spanish words for the four prelaunch patient pages (Arabic and English live in content.{ar,en}.json). Machine draft, review pending; no clinical claim.
export interface PfPage { title: string; lead: string; points: { t: string; b: string }[]; steps: string[]; note: string }
export const PF_PAGES: Record<"fr" | "es", Record<string, PfPage>> = {
  "fr": {
    "health-vault": {
      "title": "Coffre santé",
      "lead": "Un seul endroit privé pour vos rapports, résultats et ordonnances. Vous les classez, vous décidez qui voit quoi, et vous pouvez les emporter.",
      "points": [
        {
          "t": "Sans prestataire",
          "b": "Enregistrez un rapport de n'importe quel médecin ou laboratoire, même hors Kiorly. Aucune réservation n'est nécessaire."
        },
        {
          "t": "Classé à votre façon",
          "b": "Rangez par personne, médecin, date et visite, et cherchez en privé."
        },
        {
          "t": "Partagez seulement votre choix",
          "b": "Choisissez des fichiers précis pour une personne, avec une date d'expiration. Vous pouvez retirer l'accès à tout moment."
        }
      ],
      "steps": [
        "Ajouter un rapport ou un résultat",
        "Choisir la personne concernée",
        "Choisir ce qui est partagé",
        "Retirer l'accès quand vous voulez"
      ],
      "note": "Ce que vous ajoutez vous-même est signalé comme ajouté par vous. Ni Kiorly ni un médecin ne l'a vérifié."
    },
    "how-it-works": {
      "title": "Comment fonctionne Kiorly",
      "lead": "Commencez par les outils utiles seuls, puis connectez-vous aux médecins et services quand ils sont disponibles près de chez vous.",
      "points": [
        {
          "t": "Commencer seul",
          "b": "Créez un compte et classez vos propres documents. Aucun prestataire, carte de paiement ni localisation n'est requis."
        },
        {
          "t": "Se connecter quand vous voulez",
          "b": "Quand un prestataire vérifié de votre zone est sur Kiorly, vous réservez directement et voyez ses vrais horaires."
        },
        {
          "t": "Vous gardez le contrôle",
          "b": "Chaque partage a un destinataire, une expiration et un interrupteur. Rien n'est partagé par défaut."
        }
      ],
      "steps": [
        "Créer un compte",
        "Ajouter vos documents ou un rendez-vous",
        "Choisir qui voit quoi",
        "Réserver directement quand un prestataire est disponible"
      ],
      "note": "Ceci est un aperçu de test. Certains services ne sont pas encore ouverts, et chaque page le dit."
    },
    "early-access": {
      "title": "Accès anticipé",
      "lead": "Dites-nous où vous habitez et ce qui vous intéresse. Nous vous disons honnêtement ce qui est disponible dans votre zone. Tout ici est facultatif.",
      "points": [
        {
          "t": "Vos choix, séparément",
          "b": "Les tests bêta, l'avis d'ouverture de votre zone et le marketing sont trois choix distincts. S'inscrire n'en active aucun."
        },
        {
          "t": "Aucune promesse intenable",
          "b": "Nous ne promettons jamais une date ni une place dans la file, car nous ne pouvons vérifier ni l'une ni l'autre."
        },
        {
          "t": "Partez quand vous voulez",
          "b": "Changez de zone ou de choix, ou retirez-vous et soyez supprimé de toutes les listes, en une étape."
        }
      ],
      "steps": [],
      "note": "Nous demandons seulement votre ville, quartier, types de services généraux, moyen de contact et langue. Nous ne posons jamais de question sur votre santé."
    },
    "for-business": {
      "title": "Pour cliniques et prestataires",
      "lead": "Kiorly pour les professionnels est une application distincte pour les prestataires. Elle ne fait pas partie de ce site patient.",
      "points": [
        {
          "t": "Votre site et vos réservations",
          "b": "Chaque prestataire gère sa page, son agenda et ses dossiers dans sa propre application."
        },
        {
          "t": "Les patients gardent leurs dossiers",
          "b": "C'est le patient qui décide ce que voit un prestataire. S'inscrire ne donne à personne accès à l'historique d'un patient."
        },
        {
          "t": "Ouvert aux nouveaux prestataires",
          "b": "Les prestataires peuvent candidater depuis le site professionnel. Cette page n'est ni une liste de partenaires ni un résultat."
        }
      ],
      "steps": [],
      "note": "Nous ne publions ici ni noms de partenaires, ni chiffres, ni résultats."
    }
  },
  "es": {
    "health-vault": {
      "title": "Bóveda de salud",
      "lead": "Un lugar privado para sus informes, resultados y recetas. Usted los ordena, decide quién ve qué y puede llevarlos consigo.",
      "points": [
        {
          "t": "Sin necesidad de un prestador",
          "b": "Guarde un informe de cualquier médico o laboratorio, aunque no esté en Kiorly. No necesita una reserva para empezar."
        },
        {
          "t": "Ordenado a su manera",
          "b": "Organice por persona, médico, fecha y visita, y busque en privado."
        },
        {
          "t": "Comparta solo lo que elija",
          "b": "Elija archivos concretos para una persona, con caducidad. Puede retirar el acceso en cualquier momento."
        }
      ],
      "steps": [
        "Añadir un informe o resultado",
        "Elegir de quién es",
        "Elegir qué compartir",
        "Retirar el acceso cuando quiera"
      ],
      "note": "Lo que sube usted mismo se marca como añadido por usted. Ni Kiorly ni un médico lo han verificado."
    },
    "how-it-works": {
      "title": "Cómo funciona Kiorly",
      "lead": "Empiece con las herramientas útiles por sí solas y conéctese con médicos y servicios cuando estén disponibles donde vive.",
      "points": [
        {
          "t": "Empiece solo",
          "b": "Cree una cuenta y ordene sus propios documentos. No necesita prestador, tarjeta ni ubicación."
        },
        {
          "t": "Conéctese cuando quiera",
          "b": "Cuando un prestador verificado de su zona esté en Kiorly, podrá reservar directamente y ver sus horarios reales."
        },
        {
          "t": "Usted tiene el control",
          "b": "Cada envío tiene un destinatario, una caducidad y un interruptor. Nada se comparte por defecto."
        }
      ],
      "steps": [
        "Crear una cuenta",
        "Añadir sus documentos o una cita",
        "Elegir quién ve qué",
        "Reservar directamente cuando haya un prestador"
      ],
      "note": "Esta es una vista previa de prueba. Algunos servicios aún no están abiertos y cada página lo indica."
    },
    "early-access": {
      "title": "Acceso anticipado",
      "lead": "Díganos dónde vive y qué le interesa. Le decimos con honestidad qué hay disponible en su zona. Todo aquí es opcional.",
      "points": [
        {
          "t": "Sus elecciones, por separado",
          "b": "Las pruebas beta, el aviso de apertura de su zona y el marketing son tres elecciones distintas. Apuntarse no activa ninguna."
        },
        {
          "t": "Sin promesas que no podemos cumplir",
          "b": "Nunca prometemos una fecha ni un puesto en la cola, porque no podemos verificar ninguno."
        },
        {
          "t": "Salga cuando quiera",
          "b": "Cambie de zona o de elecciones, o retírese y se le elimina de todas las listas, en un paso."
        }
      ],
      "steps": [],
      "note": "Solo pedimos su ciudad, distrito, tipos generales de servicio, forma de contacto e idioma. Nunca preguntamos por su salud."
    },
    "for-business": {
      "title": "Para clínicas y prestadores",
      "lead": "Kiorly para negocios es una aplicación aparte para prestadores. No forma parte de este sitio para pacientes.",
      "points": [
        {
          "t": "Su sitio y sus reservas",
          "b": "Cada prestador gestiona su página, agenda e historiales en su propia aplicación."
        },
        {
          "t": "Los pacientes conservan sus historiales",
          "b": "El paciente decide qué ve un prestador. Unirse no da a nadie acceso al historial de un paciente."
        },
        {
          "t": "Abierto a nuevos prestadores",
          "b": "Los prestadores pueden solicitar el alta desde el sitio de negocios. Esta página no es una lista de socios ni un resultado."
        }
      ],
      "steps": [],
      "note": "Aquí no publicamos nombres de socios, cifras ni resultados."
    }
  }
};
