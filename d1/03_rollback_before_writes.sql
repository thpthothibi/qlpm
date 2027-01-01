-- Only while both APIs are offline. Entire DELETE and all trigger effects are atomic.
CREATE TRIGGER IF NOT EXISTS undo_v25 BEFORE DELETE ON snapshot_v24 BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM years WHERE label=OLD.label AND revision=OLD.revision)
 OR EXISTS(SELECT 1 FROM year_state s WHERE NOT EXISTS(SELECT 1 FROM snapshot_v24 a WHERE a.label=s.year_label))
 THEN RAISE(ABORT,'New changes present; rollback blocked') END;
 DELETE FROM year_state WHERE year_label=OLD.label;
 DELETE FROM bookings WHERE year_label=OLD.label;
 DELETE FROM fault_reports WHERE year_label=OLD.label;
 DELETE FROM form_parts WHERE year_label=OLD.label;
 UPDATE years SET data=OLD.original,actor=OLD.actor,updated_at=OLD.updated_at WHERE label=OLD.label;
END;
DELETE FROM snapshot_v24;
