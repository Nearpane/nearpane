-- People pick a relay region now, not a relay: a choice of a relay that
-- announced its region becomes that region. (A relay without one is a region
-- of its own, under its id, so those choices stay as they are.)
UPDATE "users" AS u
SET "relay" = r."region"
FROM "relays" AS r
WHERE u."relay" = r."id" AND r."region" <> '';
