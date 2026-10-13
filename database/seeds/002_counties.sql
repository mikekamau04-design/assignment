-- =============================================================================
-- Seed 002  Kenya's 47 counties (official codes) with headquarters coordinates
-- =============================================================================
-- hq_location is the approximate county headquarters town (longitude, latitude).
-- It centres maps and is the fallback for county detection until boundary
-- polygons are imported (scripts/import-boundaries.js).

INSERT INTO counties (id, name, slug, hq_location)
SELECT v.id, v.name, v.slug, ST_SetSRID(ST_MakePoint(v.lng, v.lat), 4326)::geography
FROM (VALUES
  ( 1, 'Mombasa',         'mombasa',          39.6682, -4.0435),
  ( 2, 'Kwale',           'kwale',            39.4521, -4.1737),
  ( 3, 'Kilifi',          'kilifi',           39.8499, -3.6305),
  ( 4, 'Tana River',      'tana-river',       40.0290, -1.4990),
  ( 5, 'Lamu',            'lamu',             40.9020, -2.2717),
  ( 6, 'Taita-Taveta',    'taita-taveta',     38.3649, -3.4017),
  ( 7, 'Garissa',         'garissa',          39.6461, -0.4532),
  ( 8, 'Wajir',           'wajir',            40.0573,  1.7471),
  ( 9, 'Mandera',         'mandera',          41.8569,  3.9373),
  (10, 'Marsabit',        'marsabit',         37.9899,  2.3284),
  (11, 'Isiolo',          'isiolo',           37.5822,  0.3546),
  (12, 'Meru',            'meru',             37.6559,  0.0463),
  (13, 'Tharaka-Nithi',   'tharaka-nithi',    37.6500, -0.3333),
  (14, 'Embu',            'embu',             37.4596, -0.5389),
  (15, 'Kitui',           'kitui',            38.0106, -1.3667),
  (16, 'Machakos',        'machakos',         37.2634, -1.5177),
  (17, 'Makueni',         'makueni',          37.6333, -1.7833),
  (18, 'Nyandarua',       'nyandarua',        36.3833, -0.2667),
  (19, 'Nyeri',           'nyeri',            36.9476, -0.4201),
  (20, 'Kirinyaga',       'kirinyaga',        37.2803, -0.4989),
  (21, 'Murang''a',       'muranga',          37.1526, -0.7210),
  (22, 'Kiambu',          'kiambu',           36.8356, -1.1714),
  (23, 'Turkana',         'turkana',          35.5973,  3.1191),
  (24, 'West Pokot',      'west-pokot',       35.1119,  1.2389),
  (25, 'Samburu',         'samburu',          36.6980,  1.0968),
  (26, 'Trans Nzoia',     'trans-nzoia',      35.0062,  1.0157),
  (27, 'Uasin Gishu',     'uasin-gishu',      35.2698,  0.5143),
  (28, 'Elgeyo-Marakwet', 'elgeyo-marakwet',  35.5081,  0.6703),
  (29, 'Nandi',           'nandi',            35.1050,  0.2033),
  (30, 'Baringo',         'baringo',          35.7430,  0.4919),
  (31, 'Laikipia',        'laikipia',         36.5381,  0.2725),
  (32, 'Nakuru',          'nakuru',           36.0800, -0.3031),
  (33, 'Narok',           'narok',            35.8600, -1.0876),
  (34, 'Kajiado',         'kajiado',          36.7768, -1.8524),
  (35, 'Kericho',         'kericho',          35.2863, -0.3689),
  (36, 'Bomet',           'bomet',            35.3416, -0.7813),
  (37, 'Kakamega',        'kakamega',         34.7519,  0.2827),
  (38, 'Vihiga',          'vihiga',           34.7208,  0.0827),
  (39, 'Bungoma',         'bungoma',          34.5606,  0.5635),
  (40, 'Busia',           'busia',            34.1115,  0.4608),
  (41, 'Siaya',           'siaya',            34.2881,  0.0612),
  (42, 'Kisumu',          'kisumu',           34.7680, -0.0917),
  (43, 'Homa Bay',        'homa-bay',         34.4571, -0.5273),
  (44, 'Migori',          'migori',           34.4731, -1.0634),
  (45, 'Kisii',           'kisii',            34.7667, -0.6817),
  (46, 'Nyamira',         'nyamira',          34.9358, -0.5633),
  (47, 'Nairobi',         'nairobi',          36.8172, -1.2864)
) AS v (id, name, slug, lng, lat)
ON CONFLICT (id) DO NOTHING;
