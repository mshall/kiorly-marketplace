// Words for the Trust Center, the service status board and the guest support path. Nothing here states an uptime, a response time or an approval:
// those come from the API only when a measurement or an approval exists, and read "not announced yet" or "unknown" otherwise.
export type TrustLang = "ar" | "en";

const ar = {
  trust: {
    sections: [
      { id: "credentials", t: "اعتماد مقدمي الخدمة", b: "نعرض شارة التوثيق فقط لمن راجعنا بياناته. اقرأ ما يعنيه التوثيق قبل أن تحجز.", to: "/doctors", state: "published" },
      { id: "access", t: "من يرى بياناتك", b: "أنت تحدد من يطّلع على سجلك الطبي، وتوقف المشاركة في أي وقت.", to: "/preferences", state: "published" },
      { id: "portability", t: "تحميل بياناتك", b: "تعرض سجلاتك وتنزّلها من حسابك. طلبات أخرى تمر عبر الدعم.", to: "/data-access", state: "published" },
      { id: "sharing", t: "مشاركة البيانات", b: "لا تُشارك بياناتك مع عيادة إلا بإذنك، وتظهر لك سجلات من اطّلع عليها.", to: "/data-access", state: "published" },
      { id: "resilience", t: "جاهزية الخدمة", b: "نعرض حالة كل مكوّن بقياس فعلي ووقت آخر قياس. ما لم يُقَس نقول إنه غير معروف.", to: "/status", state: "published" },
      { id: "support", t: "الدعم والشكاوى والاسترداد", b: "طريق واضح للوصول إلينا حتى لو لم تستطع الدخول إلى حسابك، برقم مرجعي ومسؤول ومسار تصعيد.", to: "/support", state: "published" },
      { id: "incidents", t: "الحوادث والصيانة", b: "سجل منشور بما حدث ومتى انتهى، بدون تجميل.", to: "/status#incidents", state: "published" },
      { id: "policies", t: "إصدارات السياسات", b: "النصوص الرسمية لسياسة الخصوصية وشروط الاستخدام لم تُعتمد بعد، ولذلك لا نعرض رقم إصدار. ننشرها وإصدارها هنا فور اعتمادها.", to: "/privacy", state: "pending" },
    ],
    published: "منشور", pending: "قيد الاعتماد", open: "افتح",
    foot: "هذه الصفحة تجمع الروابط فقط. لا تعني أي شهادة أو اعتماد لم نذكره صراحة في الصفحة المرتبطة.",
  },
  status: {
    asOf: "آخر تحديث للصفحة", overall: { OPERATIONAL: "كل المكوّنات المقاسة تعمل", DEGRADED: "بعض المكوّنات بطيئة أو متأثرة", OUTAGE: "هناك عطل في مكوّن", MAINTENANCE: "صيانة مجدولة", UNKNOWN: "لم نقس كل المكوّنات بعد" },
    componentTitle: "حالة المكوّنات",
    components: { identity: "تسجيل الدخول والهوية", bookings: "الحجوزات", payments: "المدفوعات", notifications: "الإشعارات", business_services: "خدمات كيورلي للأعمال", results: "النتائج" },
    state: { OPERATIONAL: "يعمل", DEGRADED: "متأثر", OUTAGE: "عطل", MAINTENANCE: "صيانة", UNKNOWN: "غير معروف" },
    measuredAgo: "آخر قياس", never: "لم يُقَس بعد", stale: "القياس قديم، لذلك الحالة غير معروفة", sampled: "نسبة النجاح في القياسات خلال 24 ساعة", samples: "قياسًا", fewSamples: "عدد القياسات لا يكفي لعرض نسبة.",
    marketTitle: "إغلاق السوق ليس عطلًا", marketBody: "الحجز في بعض الأسواق لم يبدأ بعد لأن الإطلاق لم يُعتمد. هذا قرار إطلاق وليس خللًا في أي مكوّن.", marketNow: { PRELAUNCH: "الحجز في مصر لم يبدأ بعد.", LIVE: "الحجز في مصر متاح.", PAUSED: "الحجز في مصر موقوف مؤقتًا.", INTERNAL_TEST: "بيئة اختبار.", INVESTOR_DEMO: "بيئة عرض." },
    historyTitle: "الحوادث والصيانة", historyEmpty: "لا توجد حوادث أو صيانة منشورة. هذا لا يعني أن كل شيء مقاس.", resolved: "انتهى", ongoing: "مستمر", incident: "حادث", maintenance: "صيانة",
    failed: "تعذّر تحميل الحالة الآن. هذا لا يعني أن الخدمة متوقفة.", loading: "جارٍ التحميل", report: "لم تستطع الدخول أو الحجز؟ افتح طلب دعم",
  },
  support: {
    title: "لا تستطيع الدخول إلى حسابك؟", lead: "اترك رقمك أو بريدك ونتواصل معك. لا تحتاج حسابًا، ولا نطلب أي معلومات طبية.",
    facts: "ما يمكنك توقعه", owner: "المسؤول", ownerValue: "فريق دعم كيورلي", escalation: "التصعيد", escalationValue: "موظف الدعم، ثم مسؤول الدعم، ثم مسؤول العمليات",
    hours: "مواعيد الدعم", response: "الرد الأول", complaint: "معالجة الشكوى", refund: "مدة الاسترداد", notAnnounced: "لم تُعلن بعد", hoursUnit: "ساعة", daysUnit: "يوم",
    category: "ما المشكلة؟", cats: { LOCKED_OUT: "لا أستطيع تسجيل الدخول", COMPLAINT: "شكوى", REFUND: "سؤال عن استرداد", OTHER: "أمر آخر" },
    contact: "رقم موبايلك أو بريدك الإلكتروني", contactHint: "نستخدمه للرد عليك فقط.", consent: "أوافق أن تتواصل معي كيورلي بخصوص هذا الطلب فقط.",
    submit: "أرسل الطلب", sending: "جارٍ الإرسال", invalid: "اكتب رقم موبايل مصري أو بريدًا إلكترونيًا صحيحًا واختر الموافقة.", failed: "تعذّر إرسال الطلب. جرّب مرة أخرى.", tooMany: "محاولات كثيرة. جرّب بعد قليل.",
    done: "استلمنا طلبك", ref: "رقمك المرجعي", keep: "احتفظ بهذا الرقم. تتابع به طلبك ولا يظهر فيه أي بيانات شخصية.",
    lookupTitle: "تابع طلبك", lookupRef: "الرقم المرجعي", lookupContact: "الرقم أو البريد المسجّل بالطلب", lookup: "اعرض الحالة", lookupMiss: "لا يوجد طلب يطابق هذه البيانات.",
    status: { OPEN: "مفتوح", IN_PROGRESS: "قيد المعالجة", RESOLVED: "تم الحل", CLOSED: "مغلق" }, owners: { support_agent: "موظف الدعم", support_lead: "مسؤول الدعم", operations_lead: "مسؤول العمليات" },
    complaintStatus: { NONE: "-", RECEIVED: "استلمنا الشكوى", UNDER_REVIEW: "تحت المراجعة", RESOLVED: "تم حلها" }, refundStatus: { NONE: "-", REQUESTED: "تم طلب الاسترداد", APPROVED: "تمت الموافقة", PAID: "تم الدفع", DECLINED: "تم الرفض" },
    level: "مستوى التصعيد", statusLabel: "الحالة", refundTimeline: "مدة الاسترداد المعتمدة", emergency: "في الطوارئ اتصل بـ 123.",
  },
};

const en: typeof ar = {
  trust: {
    sections: [
      { id: "credentials", t: "Provider credentials", b: "The verified badge appears only for providers whose details we checked. Read what verification means before you book.", to: "/doctors", state: "published" },
      { id: "access", t: "Who sees your data", b: "You decide who can see your medical record, and you can stop sharing at any time.", to: "/preferences", state: "published" },
      { id: "portability", t: "Take your data with you", b: "View and download your records from your account. Other requests go through support.", to: "/data-access", state: "published" },
      { id: "sharing", t: "Data sharing", b: "Your data is shared with a clinic only with your permission, and you can see who looked.", to: "/data-access", state: "published" },
      { id: "resilience", t: "Service resilience", b: "We show each component's state from real measurements and the time of the last one. What is not measured reads unknown.", to: "/status", state: "published" },
      { id: "support", t: "Support, complaints and refunds", b: "A clear way to reach us even when you cannot sign in, with a reference number, an owner and an escalation path.", to: "/support", state: "published" },
      { id: "incidents", t: "Incidents and maintenance", b: "A published record of what happened and when it ended, without polish.", to: "/status#incidents", state: "published" },
      { id: "policies", t: "Policy versions", b: "The official privacy policy and terms of use are not yet approved, so we show no version number. We publish them and their versions here as soon as they are.", to: "/privacy", state: "pending" },
    ],
    published: "Published", pending: "Awaiting approval", open: "Open",
    foot: "This page only gathers links. It implies no certificate or approval that the linked page does not state.",
  },
  status: {
    asOf: "Page updated", overall: { OPERATIONAL: "Every measured component is working", DEGRADED: "Some components are slow or affected", OUTAGE: "A component is down", MAINTENANCE: "Scheduled maintenance", UNKNOWN: "Not every component is measured yet" },
    componentTitle: "Component health",
    components: { identity: "Sign-in and identity", bookings: "Bookings", payments: "Payments", notifications: "Notifications", business_services: "Kiorly for Business services", results: "Results" },
    state: { OPERATIONAL: "Working", DEGRADED: "Affected", OUTAGE: "Down", MAINTENANCE: "Maintenance", UNKNOWN: "Unknown" },
    measuredAgo: "Last measured", never: "Not measured yet", stale: "The measurement is old, so the state is unknown", sampled: "Successful checks in the last 24 hours", samples: "checks", fewSamples: "Too few checks to show a percentage.",
    marketTitle: "A closed market is not an outage", marketBody: "Booking has not started in some markets because the launch is not approved. That is a launch decision, not a fault in any component.", marketNow: { PRELAUNCH: "Booking has not started in Egypt yet.", LIVE: "Booking is open in Egypt.", PAUSED: "Booking in Egypt is paused.", INTERNAL_TEST: "Test environment.", INVESTOR_DEMO: "Demo environment." },
    historyTitle: "Incidents and maintenance", historyEmpty: "No incidents or maintenance published. That does not mean everything is measured.", resolved: "Ended", ongoing: "Ongoing", incident: "Incident", maintenance: "Maintenance",
    failed: "The status could not be loaded now. That does not mean the service is down.", loading: "Loading", report: "Cannot sign in or book? Open a support request",
  },
  support: {
    title: "Cannot get into your account?", lead: "Leave your number or e-mail and we will contact you. No account needed, and we ask for no medical information.",
    facts: "What to expect", owner: "Owner", ownerValue: "The Kiorly support team", escalation: "Escalation", escalationValue: "Support agent, then support lead, then operations lead",
    hours: "Support hours", response: "First response", complaint: "Complaint handling", refund: "Refund time", notAnnounced: "Not announced yet", hoursUnit: "hours", daysUnit: "days",
    category: "What is the problem?", cats: { LOCKED_OUT: "I cannot sign in", COMPLAINT: "A complaint", REFUND: "A refund question", OTHER: "Something else" },
    contact: "Your mobile number or e-mail", contactHint: "We use it only to reply to you.", consent: "I agree that Kiorly may contact me about this request only.",
    submit: "Send request", sending: "Sending", invalid: "Enter a valid Egyptian mobile number or e-mail address and tick the consent.", failed: "Could not send the request. Please try again.", tooMany: "Too many attempts. Try again shortly.",
    done: "We received your request", ref: "Your reference", keep: "Keep this number. Use it to follow your request; it shows no personal data.",
    lookupTitle: "Follow your request", lookupRef: "Reference", lookupContact: "The number or e-mail used for the request", lookup: "Show status", lookupMiss: "No request matches these details.",
    status: { OPEN: "Open", IN_PROGRESS: "In progress", RESOLVED: "Resolved", CLOSED: "Closed" }, owners: { support_agent: "Support agent", support_lead: "Support lead", operations_lead: "Operations lead" },
    complaintStatus: { NONE: "-", RECEIVED: "Complaint received", UNDER_REVIEW: "Under review", RESOLVED: "Resolved" }, refundStatus: { NONE: "-", REQUESTED: "Refund requested", APPROVED: "Approved", PAID: "Paid", DECLINED: "Declined" },
    level: "Escalation level", statusLabel: "Status", refundTimeline: "Approved refund time", emergency: "In an emergency call 123.",
  },
};

export const trustCopy = (lang: string) => (lang.toLowerCase().startsWith("ar") ? ar : en);
