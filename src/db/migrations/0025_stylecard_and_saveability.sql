-- Migration 0025: Style Card & Saveability Coach (Ide 4 OCR)

ALTER TABLE creator_ai_personas ADD COLUMN IF NOT EXISTS style_card jsonb;

CREATE TABLE IF NOT EXISTS saveability_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES senders(id) ON DELETE CASCADE,
  input_hash text NOT NULL,
  input_text text NOT NULL,
  score integer NOT NULL,
  breakdown jsonb NOT NULL,
  edits jsonb NOT NULL DEFAULT '[]'::jsonb,
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  billing text NOT NULL,
  points_cost integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS saveability_audits_sender_idx ON saveability_audits(sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS saveability_audits_hash_idx ON saveability_audits(sender_id, input_hash);
