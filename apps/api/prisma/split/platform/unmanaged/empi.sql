CREATE TABLE public."EmpiAudit" (
    id bigint NOT NULL,
    at text NOT NULL,
    action text NOT NULL,
    kupid text,
    "refId" text,
    "operatorRef" text,
    "approverRef" text,
    reason text
);
CREATE SEQUENCE public."EmpiAudit_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public."EmpiAudit_id_seq" OWNED BY public."EmpiAudit".id;
CREATE TABLE public."EmpiChallenge" (
    "challengeId" text NOT NULL,
    kupid text NOT NULL,
    "orgRef" text NOT NULL,
    purpose text NOT NULL,
    audience text NOT NULL,
    "tokenHash" text,
    "expiresAt" text NOT NULL,
    "consumedAt" text,
    "revokedAt" text
);
CREATE TABLE public."EmpiDocumentBinding" (
    "documentId" text NOT NULL,
    kupid text NOT NULL,
    namespace text NOT NULL,
    "documentType" text NOT NULL,
    "valueBlindIndex" text NOT NULL,
    "issuingCountry" text,
    "validUntil" text,
    "revokedAt" text,
    CONSTRAINT "EmpiDocumentBinding_ns" CHECK ((namespace ~ '^[A-Z]{2}:[A-Z0-9_]+$'::text)),
    CONSTRAINT "EmpiDocumentBinding_value" CHECK ((length(btrim("valueBlindIndex")) > 0))
);
CREATE TABLE public."EmpiEvidence" (
    "evidenceId" text NOT NULL,
    kupid text NOT NULL,
    kind text NOT NULL,
    "sourceRef" text NOT NULL,
    method text NOT NULL,
    "verifierSub" text NOT NULL,
    "holderBound" boolean DEFAULT false NOT NULL,
    "verifiedAt" text NOT NULL,
    "validUntil" text,
    "revokedAt" text,
    "revokedBy" text,
    "revokeReason" text,
    "evidenceRef" text,
    CONSTRAINT "EmpiEvidence_expiry_after" CHECK ((("validUntil" IS NULL) OR ("validUntil" > "verifiedAt"))),
    CONSTRAINT "EmpiEvidence_kind" CHECK ((kind = ANY (ARRAY['self_reported'::text, 'contact_otp'::text, 'account_authenticated'::text, 'document_captured'::text, 'document_examined'::text, 'document_authenticated'::text, 'holder_verified_in_person'::text, 'authoritative_electronic'::text, 'fraud_controls_passed'::text]))),
    CONSTRAINT "EmpiEvidence_revoke_shape" CHECK (((("revokedAt" IS NULL) = (("revokedBy" IS NULL) AND ("revokeReason" IS NULL))) OR (("revokedAt" IS NOT NULL) AND ("revokedBy" IS NOT NULL) AND ("revokeReason" IS NOT NULL))))
);
CREATE TABLE public."EmpiLinkRequest" (
    "requestId" text NOT NULL,
    jti text NOT NULL,
    "subjectSub" text NOT NULL,
    "dependantId" text,
    "orgRef" text NOT NULL,
    product text NOT NULL,
    "providerOrgId" text NOT NULL,
    "localPatientRef" text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "mappingId" text,
    "createdAt" text NOT NULL,
    "expiresAt" text NOT NULL,
    "decidedAt" text,
    CONSTRAINT "EmpiLinkRequest_status" CHECK ((status = ANY (ARRAY['PENDING'::text, 'APPROVED'::text, 'DENIED'::text])))
);
CREATE TABLE public."EmpiMapping" (
    "mappingId" text NOT NULL,
    kupid text NOT NULL,
    "orgRef" text NOT NULL,
    "localPatientRef" text NOT NULL,
    status text NOT NULL,
    "linkedAt" text NOT NULL,
    "assuranceAtLink" text NOT NULL,
    "matchOutcome" text NOT NULL,
    "resolutionState" text NOT NULL,
    "revokedAt" text,
    "revokeReason" text,
    "revokedBy" text,
    CONSTRAINT "EmpiMapping_assurance" CHECK (("assuranceAtLink" = ANY (ARRAY['IA3'::text, 'IA4'::text]))),
    CONSTRAINT "EmpiMapping_refs" CHECK (((length(btrim("orgRef")) > 0) AND (length(btrim("localPatientRef")) > 0))),
    CONSTRAINT "EmpiMapping_revoked_shape" CHECK (((status <> 'REVOKED'::text) OR (("revokedAt" IS NOT NULL) AND (length(btrim(COALESCE("revokeReason", ''::text))) > 0) AND (length(btrim(COALESCE("revokedBy", ''::text))) > 0)))),
    CONSTRAINT "EmpiMapping_status" CHECK ((status = ANY (ARRAY['ACTIVE'::text, 'SUSPENDED'::text, 'REVOKED'::text])))
);
CREATE TABLE public."EmpiMaster" (
    kupid text NOT NULL,
    status text DEFAULT 'ACTIVE'::text NOT NULL,
    "mergedIntoKupid" text,
    "createdAt" text NOT NULL,
    CONSTRAINT "EmpiMaster_kupid_fmt" CHECK ((kupid ~ '^kupid_[A-Za-z0-9_-]{8,}$'::text)),
    CONSTRAINT "EmpiMaster_merge_shape" CHECK (((status = 'MERGED'::text) = ("mergedIntoKupid" IS NOT NULL))),
    CONSTRAINT "EmpiMaster_no_self_merge" CHECK ((("mergedIntoKupid" IS NULL) OR ("mergedIntoKupid" <> kupid))),
    CONSTRAINT "EmpiMaster_status" CHECK ((status = ANY (ARRAY['ACTIVE'::text, 'MERGED'::text, 'SUSPENDED'::text])))
);
CREATE TABLE public."EmpiMergeLineage" (
    "mergeId" text NOT NULL,
    "sourceKupid" text NOT NULL,
    "survivorKupid" text NOT NULL,
    at text NOT NULL,
    "operatorRef" text NOT NULL,
    "approverRef" text NOT NULL,
    reason text NOT NULL,
    "undoneAt" text,
    "undoneBy" text,
    "undoReason" text,
    CONSTRAINT "EmpiMergeLineage_distinct" CHECK (("sourceKupid" <> "survivorKupid")),
    CONSTRAINT "EmpiMergeLineage_maker_checker" CHECK ((("operatorRef" <> "approverRef") AND (length(btrim(reason)) > 0)))
);
CREATE TABLE public."EmpiMergeProposal" (
    "proposalId" text NOT NULL,
    kind text DEFAULT 'MERGE'::text NOT NULL,
    "targetMergeId" text,
    "sourceKupid" text NOT NULL,
    "survivorKupid" text NOT NULL,
    "makerSub" text NOT NULL,
    reason text NOT NULL,
    status text DEFAULT 'PROPOSED'::text NOT NULL,
    "checkerSub" text,
    "decidedAt" text,
    "mergeId" text,
    "createdAt" text NOT NULL,
    CONSTRAINT "EmpiMergeProposal_distinct" CHECK (("sourceKupid" <> "survivorKupid")),
    CONSTRAINT "EmpiMergeProposal_kind" CHECK (((kind = ANY (ARRAY['MERGE'::text, 'UNMERGE'::text])) AND ((kind = 'UNMERGE'::text) = ("targetMergeId" IS NOT NULL)))),
    CONSTRAINT "EmpiMergeProposal_maker_checker" CHECK ((("checkerSub" IS NULL) OR ("checkerSub" <> "makerSub"))),
    CONSTRAINT "EmpiMergeProposal_reason" CHECK ((length(btrim(reason)) > 0)),
    CONSTRAINT "EmpiMergeProposal_status" CHECK ((status = ANY (ARRAY['PROPOSED'::text, 'APPROVED'::text, 'REJECTED'::text, 'WITHDRAWN'::text, 'SUPERSEDED'::text])))
);
CREATE TABLE public."EmpiSubject" (
    "subjectKey" text NOT NULL,
    "subjectSub" text NOT NULL,
    "dependantId" text,
    kupid text NOT NULL,
    "createdAt" text NOT NULL
);
CREATE TABLE public."EmpiVerifierSource" (
    "sourceRef" text NOT NULL,
    "allowedKinds" text[] NOT NULL,
    status text DEFAULT 'ACTIVE'::text NOT NULL,
    "createdAt" text NOT NULL,
    "ownerRef" text,
    "allowedMethods" text[] DEFAULT '{}'::text[] NOT NULL,
    "holderBindingAllowed" boolean DEFAULT false NOT NULL,
    "createdBy" text,
    "approvedBy" text,
    "approvedAt" text,
    "disabledBy" text,
    "disabledAt" text,
    "disableReason" text,
    CONSTRAINT "EmpiVerifierSource_kinds" CHECK ((cardinality("allowedKinds") > 0)),
    CONSTRAINT "EmpiVerifierSource_maker_checker" CHECK ((("approvedBy" IS NULL) OR ("approvedBy" IS DISTINCT FROM "createdBy"))),
    CONSTRAINT "EmpiVerifierSource_status" CHECK ((status = ANY (ARRAY['PENDING'::text, 'ACTIVE'::text, 'DISABLED'::text])))
);
ALTER TABLE ONLY public."EmpiAudit" ALTER COLUMN id SET DEFAULT nextval('public."EmpiAudit_id_seq"'::regclass);
ALTER TABLE ONLY public."EmpiAudit"
    ADD CONSTRAINT "EmpiAudit_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."EmpiChallenge"
    ADD CONSTRAINT "EmpiChallenge_pkey" PRIMARY KEY ("challengeId");
ALTER TABLE ONLY public."EmpiDocumentBinding"
    ADD CONSTRAINT "EmpiDocumentBinding_pkey" PRIMARY KEY ("documentId");
ALTER TABLE ONLY public."EmpiEvidence"
    ADD CONSTRAINT "EmpiEvidence_pkey" PRIMARY KEY ("evidenceId");
ALTER TABLE ONLY public."EmpiLinkRequest"
    ADD CONSTRAINT "EmpiLinkRequest_jti_key" UNIQUE (jti);
ALTER TABLE ONLY public."EmpiLinkRequest"
    ADD CONSTRAINT "EmpiLinkRequest_pkey" PRIMARY KEY ("requestId");
ALTER TABLE ONLY public."EmpiMapping"
    ADD CONSTRAINT "EmpiMapping_pkey" PRIMARY KEY ("mappingId");
ALTER TABLE ONLY public."EmpiMaster"
    ADD CONSTRAINT "EmpiMaster_pkey" PRIMARY KEY (kupid);
ALTER TABLE ONLY public."EmpiMergeLineage"
    ADD CONSTRAINT "EmpiMergeLineage_pkey" PRIMARY KEY ("mergeId");
ALTER TABLE ONLY public."EmpiMergeProposal"
    ADD CONSTRAINT "EmpiMergeProposal_pkey" PRIMARY KEY ("proposalId");
ALTER TABLE ONLY public."EmpiSubject"
    ADD CONSTRAINT "EmpiSubject_kupid_key" UNIQUE (kupid);
ALTER TABLE ONLY public."EmpiSubject"
    ADD CONSTRAINT "EmpiSubject_pkey" PRIMARY KEY ("subjectKey");
ALTER TABLE ONLY public."EmpiVerifierSource"
    ADD CONSTRAINT "EmpiVerifierSource_pkey" PRIMARY KEY ("sourceRef");
CREATE INDEX "EmpiDocumentBinding_kupid" ON public."EmpiDocumentBinding" USING btree (kupid);
CREATE UNIQUE INDEX "EmpiDocumentBinding_one_active" ON public."EmpiDocumentBinding" USING btree (namespace, "valueBlindIndex") WHERE ("revokedAt" IS NULL);
CREATE INDEX "EmpiEvidence_kupid_idx" ON public."EmpiEvidence" USING btree (kupid);
CREATE INDEX "EmpiEvidence_source_ref_idx" ON public."EmpiEvidence" USING btree ("sourceRef", "evidenceRef");
CREATE INDEX "EmpiLinkRequest_sub_idx" ON public."EmpiLinkRequest" USING btree ("subjectSub", status);
CREATE INDEX "EmpiMapping_kupid" ON public."EmpiMapping" USING btree (kupid);
CREATE UNIQUE INDEX "EmpiMapping_one_open_per_local" ON public."EmpiMapping" USING btree ("orgRef", "localPatientRef") WHERE (status = ANY (ARRAY['ACTIVE'::text, 'SUSPENDED'::text]));
CREATE UNIQUE INDEX "EmpiMergeLineage_one_live_per_source" ON public."EmpiMergeLineage" USING btree ("sourceKupid") WHERE ("undoneAt" IS NULL);
CREATE UNIQUE INDEX "EmpiMergeProposal_one_open_per_source" ON public."EmpiMergeProposal" USING btree ("sourceKupid") WHERE (status = 'PROPOSED'::text);
CREATE INDEX "EmpiSubject_sub_idx" ON public."EmpiSubject" USING btree ("subjectSub");
ALTER TABLE ONLY public."EmpiChallenge"
    ADD CONSTRAINT "EmpiChallenge_kupid_fkey" FOREIGN KEY (kupid) REFERENCES public."EmpiMaster"(kupid);
ALTER TABLE ONLY public."EmpiDocumentBinding"
    ADD CONSTRAINT "EmpiDocumentBinding_kupid_fkey" FOREIGN KEY (kupid) REFERENCES public."EmpiMaster"(kupid);
ALTER TABLE ONLY public."EmpiEvidence"
    ADD CONSTRAINT "EmpiEvidence_kupid_fkey" FOREIGN KEY (kupid) REFERENCES public."EmpiMaster"(kupid);
ALTER TABLE ONLY public."EmpiEvidence"
    ADD CONSTRAINT "EmpiEvidence_sourceRef_fkey" FOREIGN KEY ("sourceRef") REFERENCES public."EmpiVerifierSource"("sourceRef");
ALTER TABLE ONLY public."EmpiMapping"
    ADD CONSTRAINT "EmpiMapping_kupid_fkey" FOREIGN KEY (kupid) REFERENCES public."EmpiMaster"(kupid);
ALTER TABLE ONLY public."EmpiMaster"
    ADD CONSTRAINT "EmpiMaster_mergedIntoKupid_fkey" FOREIGN KEY ("mergedIntoKupid") REFERENCES public."EmpiMaster"(kupid);
ALTER TABLE ONLY public."EmpiMergeLineage"
    ADD CONSTRAINT "EmpiMergeLineage_sourceKupid_fkey" FOREIGN KEY ("sourceKupid") REFERENCES public."EmpiMaster"(kupid);
ALTER TABLE ONLY public."EmpiMergeLineage"
    ADD CONSTRAINT "EmpiMergeLineage_survivorKupid_fkey" FOREIGN KEY ("survivorKupid") REFERENCES public."EmpiMaster"(kupid);
ALTER TABLE ONLY public."EmpiMergeProposal"
    ADD CONSTRAINT "EmpiMergeProposal_sourceKupid_fkey" FOREIGN KEY ("sourceKupid") REFERENCES public."EmpiMaster"(kupid);
ALTER TABLE ONLY public."EmpiMergeProposal"
    ADD CONSTRAINT "EmpiMergeProposal_survivorKupid_fkey" FOREIGN KEY ("survivorKupid") REFERENCES public."EmpiMaster"(kupid);
ALTER TABLE ONLY public."EmpiSubject"
    ADD CONSTRAINT "EmpiSubject_kupid_fkey" FOREIGN KEY (kupid) REFERENCES public."EmpiMaster"(kupid);
