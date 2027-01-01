-- Run immediately after migration, before accepting writes.
SELECT y.label,y.revision,
 CASE WHEN s.year_label IS NULL OR a.label IS NULL OR y.revision<>a.revision
 OR y.data<>json_remove(a.original,'$.rooms','$.bookings','$.faultReports')
 OR (SELECT count(*) FROM bookings WHERE year_label=y.label)<>coalesce(json_array_length(a.original,'$.bookings'),0)
 OR (SELECT count(*) FROM fault_reports WHERE year_label=y.label)<>json_array_length(a.original,'$.faultReports')
 OR EXISTS(SELECT 1 FROM json_each(a.original,'$.bookings') j WHERE NOT EXISTS(SELECT 1 FROM bookings b WHERE b.year_label=y.label AND b.id=json_extract(j.value,'$.id') AND b.payload=j.value))
 OR EXISTS(SELECT 1 FROM json_each(a.original,'$.faultReports') j WHERE NOT EXISTS(SELECT 1 FROM fault_reports f WHERE f.year_label=y.label AND f.id=json_extract(j.value,'$.id') AND f.payload=j.value))
 OR EXISTS(SELECT 1 FROM json_each(a.original,'$.rooms') j WHERE NOT EXISTS(SELECT 1 FROM form_parts p WHERE p.year_label=y.label AND p.room_id=j.key AND p.payload=j.value))
 THEN 'STOP' ELSE 'OK' END result,
 (SELECT count(*) FROM bookings WHERE year_label=y.label) bookings,
 (SELECT count(*) FROM fault_reports WHERE year_label=y.label) faults
 FROM years y LEFT JOIN snapshot_v24 a ON a.label=y.label LEFT JOIN year_state s ON s.year_label=y.label;
PRAGMA foreign_key_check;
