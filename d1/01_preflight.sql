SELECT label,revision,length(CAST(data AS BLOB)) bytes_before,
 json_array_length(data,'$.bookings') bookings,json_array_length(data,'$.faultReports') faults FROM years;
WITH b AS (SELECT label,json_extract(j.value,'$.week') w,json_extract(j.value,'$.day') d,json_extract(j.value,'$.period') p,
 json_extract(j.value,'$.roomId') room,json_extract(j.value,'$.username') teacher,
 upper(replace(json_extract(j.value,'$.className'),' ','')) class
 FROM years,json_each(data,'$.bookings') j WHERE NOT coalesce(json_extract(j.value,'$.cancelled'),0))
 SELECT label,w,d,p,count(*) total,count(distinct room) rooms,count(distinct teacher) teachers,count(distinct class) classes
 FROM b GROUP BY label,w,d,p HAVING total<>rooms OR total<>teachers OR total<>classes;
