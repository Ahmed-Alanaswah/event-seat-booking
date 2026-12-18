-- Finds the seats of a hold when it is confirmed or released.
CREATE INDEX seats_by_hold ON seats (hold_id) WHERE hold_id IS NOT NULL;
