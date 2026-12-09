-- Applies to organisation: all organisations (owner, 2026-12-09).
-- New role: Dashboard viewer. Kept in its own file because a new enum value cannot be used in the same transaction.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'dashboard_viewer';
