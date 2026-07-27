-- Inverse of 0026_image_catalog.sql: drop the image-generation catalog doc
-- table. The YAML seed file (data/image-models.yaml) re-seeds it on next boot.
DROP TABLE IF EXISTS "image_catalog";
