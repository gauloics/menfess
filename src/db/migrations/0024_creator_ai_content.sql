-- Migration 0024: Creator AI Content Generation (Grok 4.7)

CREATE TABLE IF NOT EXISTS creator_ai_personas (
  sender_id uuid PRIMARY KEY REFERENCES senders(id) ON DELETE CASCADE,
  x_user_id text NOT NULL,
  bio text,
  location_hint text,
  persona_summary jsonb,
  sample_tweets jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'ready',
  fetched_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS creator_ai_personas_expires_idx ON creator_ai_personas(expires_at);

CREATE TABLE IF NOT EXISTS creator_ai_generations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES senders(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  kind text NOT NULL DEFAULT 'generate',
  billing text NOT NULL,
  points_cost integer NOT NULL DEFAULT 0,
  status text NOT NULL,
  angles jsonb,
  persona_snapshot jsonb,
  error_code text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  completed_at timestamp with time zone
);

CREATE UNIQUE INDEX IF NOT EXISTS creator_ai_generations_sender_idempotency_idx ON creator_ai_generations(sender_id, idempotency_key);
CREATE INDEX IF NOT EXISTS creator_ai_generations_sender_created_idx ON creator_ai_generations(sender_id, created_at DESC);