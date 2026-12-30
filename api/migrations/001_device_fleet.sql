-- Remote Control device fleet schema (Neon / PostgreSQL)
-- Auth identities are owned by Neon Managed Better Auth in neon_auth."user".

CREATE TABLE IF NOT EXISTS public.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  device_name text NOT NULL DEFAULT 'Android device',
  device_token_hash bytea UNIQUE,
  token_rotated_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','online','offline','revoked')),
  macro_version text NOT NULL DEFAULT '2.1',
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at timestamptz,
  paired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS devices_owner_created_idx ON public.devices(owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS devices_status_seen_idx ON public.devices(status, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS public.device_members (
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner','admin','operator','viewer')),
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, user_id)
);
CREATE INDEX IF NOT EXISTS device_members_user_idx ON public.device_members(user_id, device_id);

CREATE TABLE IF NOT EXISTS public.device_pairing_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash bytea NOT NULL UNIQUE,
  created_by_user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  claimed_device_id uuid REFERENCES public.devices(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pairing_codes_expiry_idx ON public.device_pairing_codes(expires_at) WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS public.device_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  requested_by_user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  command text NOT NULL,
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','delivered','completed','failed','rejected')),
  idempotency_key text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  completed_at timestamptz,
  result jsonb,
  UNIQUE (device_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS device_commands_device_time_idx ON public.device_commands(device_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS device_commands_user_time_idx ON public.device_commands(requested_by_user_id, requested_at DESC);

CREATE TABLE IF NOT EXISTS public.device_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS device_events_device_time_idx ON public.device_events(device_id, occurred_at DESC);
