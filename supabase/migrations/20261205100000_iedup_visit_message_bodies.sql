-- Text of the UP RAMP industrial-visit emails (sent by iedup-ramp-notify kind "visit_message"; written in ramp server/visits.ts),
-- for the hover text on RAMP's Message log and the IEDUP dashboard. Keyed by the first part of the subject.
insert into public.message_body_texts (org_id, channel, template, body)
select '6dcf4229-6902-4cd4-9c7f-2d6ed4a6045d'::uuid, v.channel, v.template, v.body
from (values
  ('Email', 'Please confirm your attendance', E'Dear [name],\n\nAs a participant of the UP RAMP Fellowship Programme (Supply Chain Management and Strategy course), please confirm your attendance for the Industrial Visit to [place] on [date]. The planned reporting time is [time].\n\nPlease reply with the "Yes, I will attend" or "No, I cannot attend" button in the WhatsApp message we have sent you. For any query, contact support at [support number].'),
  ('Email', 'Reminder: please confirm your attendance', E'Dear [name],\n\nAs a participant of the UP RAMP Fellowship Programme (Supply Chain Management and Strategy course), please confirm your attendance for the Industrial Visit to [place] on [date]. The planned reporting time is [time].\n\nPlease reply with the "Yes, I will attend" or "No, I cannot attend" button in the WhatsApp message we have sent you. For any query, contact support at [support number].'),
  ('Email', 'Your seat is confirmed', E'Dear [name],\n\nYour seat is confirmed for the UP RAMP Industrial Visit to [place] on [date].\n\nReporting time: [time]. Reporting point: [reporting point].\n\nPlease carry a valid photo ID, which is required for entry. For any query, contact support at [support number].'),
  ('Email', 'Visit reminder', E'Dear [name],\n\nThis is a reminder that your UP RAMP Industrial Visit to [place] is scheduled for tomorrow, [date].\n\nPlease report at [time], [reporting point] and carry a valid photo ID. For any assistance, call [support number].')
) as v(channel, template, body)
on conflict (org_id, channel, template) do update set body = excluded.body, updated_at = now();
