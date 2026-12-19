// V7-B Personal Health Organizer + My Doctors strings (namespace `organizer`). Same copy as the web catalogue. fr and es are MACHINE_DRAFT pending native review.
export const en = {
  "organizer": {
    "title": "My health organizer",
    "hint": "Keep your reports, doctors and appointments in one private place. No doctor, payment or location needed.",
    "tab": {
      "docs": "Documents",
      "doctors": "My doctors",
      "appts": "Appointments"
    },
    "empty": {
      "title": "Start with the first thing you have",
      "hint": "Add a report, save your doctor or write down your next appointment. Only you can see it.",
      "addDoc": "Add a document",
      "addDoctor": "Save a doctor",
      "addAppt": "Add an appointment"
    },
    "search": "Search my documents",
    "filter": {
      "person": "Person",
      "category": "Category",
      "doctor": "Doctor",
      "all": "All",
      "archived": "Show archived"
    },
    "self": "Me",
    "none": "None",
    "cat": {
      "EXTERNAL_REPORT": "External report",
      "LAB_RESULT": "Lab result",
      "PRESCRIPTION_IMAGE": "Prescription image",
      "IMAGING_REPORT": "Imaging report",
      "INSURANCE_CARD": "Insurance card",
      "PERSONAL_NOTE": "Personal note",
      "MEDICATION_LIST": "My medication list",
      "FAMILY_DOCUMENT": "Family document",
      "OTHER": "Other"
    },
    "origin": {
      "PATIENT_ENTERED": "Entered by you",
      "IMPORTED": "Imported",
      "PROVIDER_ISSUED": "Issued by a provider",
      "CORRECTED": "Corrected record"
    },
    "verify": {
      "UNVERIFIED": "Not verified",
      "VERIFIED_BY_PROVIDER": "Verified by the provider"
    },
    "uploadedBy": {
      "OTHER": "Uploaded by someone else"
    },
    "status": {
      "QUARANTINED": "Blocked for safety",
      "UNDER_REVIEW": "Under review: wrong person?",
      "ARCHIVED": "Archived"
    },
    "quarantine": {
      "ACTIVE_CONTENT": "This PDF contains active content and was not kept.",
      "MIME_MISMATCH": "The file does not match its type and was not kept."
    },
    "add": {
      "title": "Add to my organizer",
      "file": "File (PDF, JPEG or PNG, up to 5 MB)",
      "text": "Text",
      "titleField": "Title",
      "category": "Category",
      "date": "Document date",
      "person": "This is for",
      "doctor": "Doctor (optional)",
      "tags": "Tags, separated by commas",
      "note": "Private note (only you)",
      "source": "Where it came from",
      "src": {
        "PATIENT_ENTERED": "I am entering it",
        "IMPORTED": "I received it from elsewhere"
      },
      "save": "Save",
      "cancel": "Cancel",
      "saving": "Saving…",
      "saved": "Saved. It is not verified by any provider.",
      "needTitle": "Add a title",
      "needFile": "Choose a file",
      "tooBig": "The file is larger than 5 MB",
      "badType": "Only PDF, JPEG and PNG files",
      "retry": "Connection lost. Your upload is kept: tap to resume.",
      "resume": "Resume upload",
      "progress": "Uploading {{done}} of {{total}}"
    },
    "item": {
      "preview": "Preview",
      "edit": "Edit",
      "archive": "Archive",
      "restore": "Restore",
      "delete": "Delete",
      "wrong": "Wrong person",
      "version": "Version {{n}}",
      "newVersion": "Add a new version",
      "deleteTitle": "Delete this item?",
      "deleteBody": "The file and its notes are removed from Kiorly. This cannot be undone.",
      "cantDelete": "A provider original cannot be deleted; you can archive it.",
      "close": "Close",
      "wrongTitle": "Is this the wrong person?",
      "wrongBody": "The item is hidden and nobody can open it until you decide.",
      "reassign": "Move to another person",
      "keep": "It is correct, keep it",
      "protected": "Protected preview: not stored in your browser history."
    },
    "export": "Export my data",
    "exported": "Export downloaded",
    "errors": {
      "generic": "Something went wrong. Nothing was lost; try again.",
      "offline": "You are offline. Your changes were not sent.",
      "forbidden": "You cannot manage this person."
    },
    "doc": {
      "add": "Save a doctor",
      "name": "Name",
      "kindLabel": "Type",
      "kind": {
        "PRACTITIONER": "Practitioner",
        "FACILITY": "Facility"
      },
      "specialty": "Specialty (optional)",
      "phone": "Phone (optional)",
      "address": "Address (optional)",
      "note": "Private note",
      "emptyTitle": "No doctors saved yet",
      "emptyHint": "Save the doctors you already see. This list is private: it is never published and never used to contact you.",
      "duplicates": "These look like the same contact. Merge them? You can undo it.",
      "merge": "Merge into the first",
      "unmerge": "Undo merge",
      "merged": "Merged",
      "docs": "{{n}} documents",
      "delete": "Delete contact",
      "archive": "Archive"
    },
    "conn": {
      "SAVED_PRIVATELY": "Saved privately",
      "CONNECTION_REQUESTED": "Connection requested",
      "VERIFIED_CONNECTION": "Verified connection",
      "explain": {
        "SAVED_PRIVATELY": "Only you can see this contact. The doctor does not know about it.",
        "CONNECTION_REQUESTED": "You asked this provider to connect. They see nothing of your history until you share something.",
        "VERIFIED_CONNECTION": "The provider confirmed the connection. Your private history is still only yours."
      },
      "request": "Request a connection",
      "providerCode": "Provider code (from the provider's Kiorly page)",
      "send": "Send request",
      "reverse": "Undo this link",
      "reversed": "Link undone. Your saved history is kept.",
      "requested": "Request sent."
    },
    "appt": {
      "add": "Add an appointment",
      "title": "What is it?",
      "starts": "Date and time",
      "place": "Place (optional)",
      "note": "Private note",
      "badge": "Your own entry, not a booking",
      "explain": "This is a reminder you wrote. It is not a reservation with a provider and nobody was notified.",
      "cancel": "Cancel appointment",
      "done": "Mark done",
      "emptyTitle": "No appointments yet",
      "emptyHint": "Write down the visits you plan, even with doctors who are not on Kiorly.",
      "status": {
        "PLANNED": "Planned",
        "CANCELLED": "Cancelled",
        "DONE": "Done"
      }
    },
    "disabled": "The organizer is not available in this environment yet."
  }
};
export const ar: typeof en = {
  "organizer": {
    "title": "منظّم صحتي",
    "hint": "احتفظ بتقاريرك وأطبائك ومواعيدك في مكان خاص واحد. لا تحتاج طبيبًا ولا دفعًا ولا موقعًا.",
    "tab": {
      "docs": "المستندات",
      "doctors": "أطبائي",
      "appts": "المواعيد"
    },
    "empty": {
      "title": "ابدأ بأول شيء عندك",
      "hint": "أضف تقريرًا، أو احفظ طبيبك، أو سجّل موعدك القادم. أنت وحدك من يراه.",
      "addDoc": "أضف مستندًا",
      "addDoctor": "احفظ طبيبًا",
      "addAppt": "أضف موعدًا"
    },
    "search": "ابحث في مستنداتي",
    "filter": {
      "person": "الشخص",
      "category": "النوع",
      "doctor": "الطبيب",
      "all": "الكل",
      "archived": "إظهار المؤرشف"
    },
    "self": "أنا",
    "none": "بدون",
    "cat": {
      "EXTERNAL_REPORT": "تقرير خارجي",
      "LAB_RESULT": "نتيجة تحليل",
      "PRESCRIPTION_IMAGE": "صورة روشتة",
      "IMAGING_REPORT": "تقرير أشعة",
      "INSURANCE_CARD": "كارت التأمين",
      "PERSONAL_NOTE": "ملاحظة شخصية",
      "MEDICATION_LIST": "قائمة أدويتي",
      "FAMILY_DOCUMENT": "مستند عائلي",
      "OTHER": "أخرى"
    },
    "origin": {
      "PATIENT_ENTERED": "أدخلته أنت",
      "IMPORTED": "مستورد",
      "PROVIDER_ISSUED": "صادر من مقدّم خدمة",
      "CORRECTED": "سجل مصحَّح"
    },
    "verify": {
      "UNVERIFIED": "غير موثّق",
      "VERIFIED_BY_PROVIDER": "موثّق من مقدّم الخدمة"
    },
    "uploadedBy": {
      "OTHER": "رفعه شخص آخر"
    },
    "status": {
      "QUARANTINED": "محظور لأسباب أمان",
      "UNDER_REVIEW": "قيد المراجعة: شخص خاطئ؟",
      "ARCHIVED": "مؤرشف"
    },
    "quarantine": {
      "ACTIVE_CONTENT": "ملف PDF يحتوي على محتوى نشط ولم يُحفظ.",
      "MIME_MISMATCH": "الملف لا يطابق نوعه ولم يُحفظ."
    },
    "add": {
      "title": "أضف إلى منظّمي",
      "file": "ملف (PDF أو JPEG أو PNG حتى 5 ميجا)",
      "text": "نص",
      "titleField": "العنوان",
      "category": "النوع",
      "date": "تاريخ المستند",
      "person": "هذا لـ",
      "doctor": "الطبيب (اختياري)",
      "tags": "وسوم مفصولة بفواصل",
      "note": "ملاحظة خاصة (لك فقط)",
      "source": "مصدره",
      "src": {
        "PATIENT_ENTERED": "أنا أدخلته",
        "IMPORTED": "استلمته من جهة أخرى"
      },
      "save": "حفظ",
      "cancel": "إلغاء",
      "saving": "جارٍ الحفظ…",
      "saved": "تم الحفظ. لم يوثّقه أي مقدّم خدمة.",
      "needTitle": "أضف عنوانًا",
      "needFile": "اختر ملفًا",
      "tooBig": "الملف أكبر من 5 ميجا",
      "badType": "ملفات PDF وJPEG وPNG فقط",
      "retry": "انقطع الاتصال. رفعك محفوظ: اضغط للاستكمال.",
      "resume": "استكمال الرفع",
      "progress": "رفع {{done}} من {{total}}"
    },
    "item": {
      "preview": "معاينة",
      "edit": "تعديل",
      "archive": "أرشفة",
      "restore": "استعادة",
      "delete": "حذف",
      "wrong": "شخص خاطئ",
      "version": "النسخة {{n}}",
      "newVersion": "أضف نسخة جديدة",
      "deleteTitle": "حذف هذا العنصر؟",
      "deleteBody": "يُحذف الملف وملاحظاته من كيورلي ولا يمكن التراجع.",
      "cantDelete": "لا يمكن حذف أصل صادر من مقدّم خدمة، لكن يمكنك أرشفته.",
      "close": "إغلاق",
      "wrongTitle": "هل هذا شخص خاطئ؟",
      "wrongBody": "يُخفى العنصر ولا يستطيع أحد فتحه حتى تقرر.",
      "reassign": "انقله لشخص آخر",
      "keep": "صحيح، أبقِه",
      "protected": "معاينة محمية: لا تُحفظ في سجل المتصفح."
    },
    "export": "صدّر بياناتي",
    "exported": "تم تنزيل الملف",
    "errors": {
      "generic": "حدث خطأ. لم يضع شيء، حاول مرة أخرى.",
      "offline": "أنت غير متصل. لم تُرسل تعديلاتك.",
      "forbidden": "لا يمكنك إدارة هذا الشخص."
    },
    "doc": {
      "add": "احفظ طبيبًا",
      "name": "الاسم",
      "kindLabel": "النوع",
      "kind": {
        "PRACTITIONER": "طبيب/ممارس",
        "FACILITY": "منشأة"
      },
      "specialty": "التخصص (اختياري)",
      "phone": "الهاتف (اختياري)",
      "address": "العنوان (اختياري)",
      "note": "ملاحظة خاصة",
      "emptyTitle": "لم تحفظ أي طبيب بعد",
      "emptyHint": "احفظ الأطباء الذين تزورهم. القائمة خاصة: لا تُنشر ولا تُستخدم للتواصل معك.",
      "duplicates": "يبدو أن هذه جهة واحدة. هل تدمجها؟ يمكنك التراجع.",
      "merge": "ادمج في الأولى",
      "unmerge": "تراجع عن الدمج",
      "merged": "تم الدمج",
      "docs": "{{n}} مستندات",
      "delete": "حذف الجهة",
      "archive": "أرشفة"
    },
    "conn": {
      "SAVED_PRIVATELY": "محفوظ بشكل خاص",
      "CONNECTION_REQUESTED": "تم طلب الربط",
      "VERIFIED_CONNECTION": "ربط موثّق",
      "explain": {
        "SAVED_PRIVATELY": "أنت وحدك ترى هذه الجهة. الطبيب لا يعلم بها.",
        "CONNECTION_REQUESTED": "طلبت من مقدّم الخدمة الربط. لا يرى شيئًا من سجلك حتى تشارك شيئًا.",
        "VERIFIED_CONNECTION": "أكّد مقدّم الخدمة الربط. سجلك الخاص ما زال لك وحدك."
      },
      "request": "اطلب الربط",
      "providerCode": "رمز مقدّم الخدمة (من صفحته على كيورلي)",
      "send": "أرسل الطلب",
      "reverse": "تراجع عن الربط",
      "reversed": "تم التراجع. سجلك المحفوظ باقٍ.",
      "requested": "تم إرسال الطلب."
    },
    "appt": {
      "add": "أضف موعدًا",
      "title": "ما هو؟",
      "starts": "التاريخ والوقت",
      "place": "المكان (اختياري)",
      "note": "ملاحظة خاصة",
      "badge": "إدخالك أنت، ليس حجزًا",
      "explain": "هذا تذكير كتبته أنت. ليس حجزًا مع مقدّم خدمة ولم يُبلَّغ أحد.",
      "cancel": "إلغاء الموعد",
      "done": "تم",
      "emptyTitle": "لا مواعيد بعد",
      "emptyHint": "سجّل زياراتك المخططة حتى مع أطباء ليسوا على كيورلي.",
      "status": {
        "PLANNED": "مخطط",
        "CANCELLED": "ملغى",
        "DONE": "تم"
      }
    },
    "disabled": "المنظّم غير متاح في هذه البيئة بعد."
  }
};
