-- P5a (W566, D09 wave 6, 27 Dec 2026): REVERSIBLE quarantine of the Marketplace copy of the vertical booking table. The owner is the Provider (its own database); the Marketplace holds no reader or writer.
-- The table is renamed, never dropped: no data moves, indexes, constraints and grants follow, and the exact opposite statement (rename back) restores it in seconds. P5b (the DROP of the holding name)
-- is a separate reviewed file after the intensive validation gate, and is NOT in this change. Only for a database that holds the Marketplace alone: the guard refuses a shared database,
-- where this table would be the owner's table.
DO $$
BEGIN
  IF to_regclass('public."RegistryFacility"') IS NOT NULL OR to_regclass('public."BookingIntent"') IS NOT NULL THEN
    RAISE EXCEPTION 'shared database: a Provider-owned table exists in this database, refusing to quarantine VerticalBooking';
  END IF;
END $$;

ALTER TABLE "VerticalBooking" RENAME TO "VerticalBooking_p5_retired";
