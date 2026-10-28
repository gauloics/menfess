ALTER TABLE oauth_states ADD COLUMN base_id uuid REFERENCES bases(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX bases_x_user_id_uniq ON bases (x_user_id) WHERE x_user_id IS NOT NULL;
