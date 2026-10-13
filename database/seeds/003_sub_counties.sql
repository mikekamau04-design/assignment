-- =============================================================================
-- Seed 003  Sub-counties: Kenya's 290 constituencies, grouped by county code
-- =============================================================================
-- See docs/00-specification-analysis.md (C9) for why constituencies are used.
-- Super Admin can add, rename or disable entries from Kenya Location Management.

INSERT INTO sub_counties (county_id, name)
SELECT v.county_id, v.name
FROM (VALUES
  -- 1 Mombasa
  (1, 'Changamwe'), (1, 'Jomvu'), (1, 'Kisauni'), (1, 'Nyali'), (1, 'Likoni'), (1, 'Mvita'),
  -- 2 Kwale
  (2, 'Msambweni'), (2, 'Lunga Lunga'), (2, 'Matuga'), (2, 'Kinango'),
  -- 3 Kilifi
  (3, 'Kilifi North'), (3, 'Kilifi South'), (3, 'Kaloleni'), (3, 'Rabai'), (3, 'Ganze'), (3, 'Malindi'), (3, 'Magarini'),
  -- 4 Tana River
  (4, 'Garsen'), (4, 'Galole'), (4, 'Bura'),
  -- 5 Lamu
  (5, 'Lamu East'), (5, 'Lamu West'),
  -- 6 Taita-Taveta
  (6, 'Taveta'), (6, 'Wundanyi'), (6, 'Mwatate'), (6, 'Voi'),
  -- 7 Garissa
  (7, 'Garissa Township'), (7, 'Balambala'), (7, 'Lagdera'), (7, 'Dadaab'), (7, 'Fafi'), (7, 'Ijara'),
  -- 8 Wajir
  (8, 'Wajir North'), (8, 'Wajir East'), (8, 'Tarbaj'), (8, 'Wajir West'), (8, 'Eldas'), (8, 'Wajir South'),
  -- 9 Mandera
  (9, 'Mandera West'), (9, 'Banissa'), (9, 'Mandera North'), (9, 'Mandera South'), (9, 'Mandera East'), (9, 'Lafey'),
  -- 10 Marsabit
  (10, 'Moyale'), (10, 'North Horr'), (10, 'Saku'), (10, 'Laisamis'),
  -- 11 Isiolo
  (11, 'Isiolo North'), (11, 'Isiolo South'),
  -- 12 Meru
  (12, 'Igembe South'), (12, 'Igembe Central'), (12, 'Igembe North'), (12, 'Tigania West'), (12, 'Tigania East'),
  (12, 'North Imenti'), (12, 'Buuri'), (12, 'Central Imenti'), (12, 'South Imenti'),
  -- 13 Tharaka-Nithi
  (13, 'Maara'), (13, 'Chuka/Igambang''ombe'), (13, 'Tharaka'),
  -- 14 Embu
  (14, 'Manyatta'), (14, 'Runyenjes'), (14, 'Mbeere South'), (14, 'Mbeere North'),
  -- 15 Kitui
  (15, 'Mwingi North'), (15, 'Mwingi West'), (15, 'Mwingi Central'), (15, 'Kitui West'), (15, 'Kitui Rural'),
  (15, 'Kitui Central'), (15, 'Kitui East'), (15, 'Kitui South'),
  -- 16 Machakos
  (16, 'Masinga'), (16, 'Yatta'), (16, 'Kangundo'), (16, 'Matungulu'), (16, 'Kathiani'), (16, 'Mavoko'),
  (16, 'Machakos Town'), (16, 'Mwala'),
  -- 17 Makueni
  (17, 'Mbooni'), (17, 'Kilome'), (17, 'Kaiti'), (17, 'Makueni'), (17, 'Kibwezi West'), (17, 'Kibwezi East'),
  -- 18 Nyandarua
  (18, 'Kinangop'), (18, 'Kipipiri'), (18, 'Ol Kalou'), (18, 'Ol Jorok'), (18, 'Ndaragwa'),
  -- 19 Nyeri
  (19, 'Tetu'), (19, 'Kieni'), (19, 'Mathira'), (19, 'Othaya'), (19, 'Mukurweini'), (19, 'Nyeri Town'),
  -- 20 Kirinyaga
  (20, 'Mwea'), (20, 'Gichugu'), (20, 'Ndia'), (20, 'Kirinyaga Central'),
  -- 21 Murang'a
  (21, 'Kangema'), (21, 'Mathioya'), (21, 'Kiharu'), (21, 'Kigumo'), (21, 'Maragwa'), (21, 'Kandara'), (21, 'Gatanga'),
  -- 22 Kiambu
  (22, 'Gatundu South'), (22, 'Gatundu North'), (22, 'Juja'), (22, 'Thika Town'), (22, 'Ruiru'), (22, 'Githunguri'),
  (22, 'Kiambu'), (22, 'Kiambaa'), (22, 'Kabete'), (22, 'Kikuyu'), (22, 'Limuru'), (22, 'Lari'),
  -- 23 Turkana
  (23, 'Turkana North'), (23, 'Turkana West'), (23, 'Turkana Central'), (23, 'Loima'), (23, 'Turkana South'),
  (23, 'Turkana East'),
  -- 24 West Pokot
  (24, 'Kapenguria'), (24, 'Sigor'), (24, 'Kacheliba'), (24, 'Pokot South'),
  -- 25 Samburu
  (25, 'Samburu West'), (25, 'Samburu North'), (25, 'Samburu East'),
  -- 26 Trans Nzoia
  (26, 'Kwanza'), (26, 'Endebess'), (26, 'Saboti'), (26, 'Kiminini'), (26, 'Cherangany'),
  -- 27 Uasin Gishu
  (27, 'Soy'), (27, 'Turbo'), (27, 'Moiben'), (27, 'Ainabkoi'), (27, 'Kapseret'), (27, 'Kesses'),
  -- 28 Elgeyo-Marakwet
  (28, 'Marakwet East'), (28, 'Marakwet West'), (28, 'Keiyo North'), (28, 'Keiyo South'),
  -- 29 Nandi
  (29, 'Tinderet'), (29, 'Aldai'), (29, 'Nandi Hills'), (29, 'Chesumei'), (29, 'Emgwen'), (29, 'Mosop'),
  -- 30 Baringo
  (30, 'Tiaty'), (30, 'Baringo North'), (30, 'Baringo Central'), (30, 'Baringo South'), (30, 'Mogotio'),
  (30, 'Eldama Ravine'),
  -- 31 Laikipia
  (31, 'Laikipia West'), (31, 'Laikipia East'), (31, 'Laikipia North'),
  -- 32 Nakuru
  (32, 'Molo'), (32, 'Njoro'), (32, 'Naivasha'), (32, 'Gilgil'), (32, 'Kuresoi South'), (32, 'Kuresoi North'),
  (32, 'Subukia'), (32, 'Rongai'), (32, 'Bahati'), (32, 'Nakuru Town West'), (32, 'Nakuru Town East'),
  -- 33 Narok
  (33, 'Kilgoris'), (33, 'Emurua Dikirr'), (33, 'Narok North'), (33, 'Narok East'), (33, 'Narok South'), (33, 'Narok West'),
  -- 34 Kajiado
  (34, 'Kajiado North'), (34, 'Kajiado Central'), (34, 'Kajiado East'), (34, 'Kajiado West'), (34, 'Kajiado South'),
  -- 35 Kericho
  (35, 'Kipkelion East'), (35, 'Kipkelion West'), (35, 'Ainamoi'), (35, 'Bureti'), (35, 'Belgut'), (35, 'Sigowet/Soin'),
  -- 36 Bomet
  (36, 'Sotik'), (36, 'Chepalungu'), (36, 'Bomet East'), (36, 'Bomet Central'), (36, 'Konoin'),
  -- 37 Kakamega
  (37, 'Lugari'), (37, 'Likuyani'), (37, 'Malava'), (37, 'Lurambi'), (37, 'Navakholo'), (37, 'Mumias West'),
  (37, 'Mumias East'), (37, 'Matungu'), (37, 'Butere'), (37, 'Khwisero'), (37, 'Shinyalu'), (37, 'Ikolomani'),
  -- 38 Vihiga
  (38, 'Vihiga'), (38, 'Sabatia'), (38, 'Hamisi'), (38, 'Luanda'), (38, 'Emuhaya'),
  -- 39 Bungoma
  (39, 'Mt. Elgon'), (39, 'Sirisia'), (39, 'Kabuchai'), (39, 'Bumula'), (39, 'Kanduyi'), (39, 'Webuye East'),
  (39, 'Webuye West'), (39, 'Kimilili'), (39, 'Tongaren'),
  -- 40 Busia
  (40, 'Teso North'), (40, 'Teso South'), (40, 'Nambale'), (40, 'Matayos'), (40, 'Butula'), (40, 'Funyula'),
  (40, 'Budalangi'),
  -- 41 Siaya
  (41, 'Ugenya'), (41, 'Ugunja'), (41, 'Alego Usonga'), (41, 'Gem'), (41, 'Bondo'), (41, 'Rarieda'),
  -- 42 Kisumu
  (42, 'Kisumu East'), (42, 'Kisumu West'), (42, 'Kisumu Central'), (42, 'Seme'), (42, 'Nyando'), (42, 'Muhoroni'),
  (42, 'Nyakach'),
  -- 43 Homa Bay
  (43, 'Kasipul'), (43, 'Kabondo Kasipul'), (43, 'Karachuonyo'), (43, 'Rangwe'), (43, 'Homa Bay Town'), (43, 'Ndhiwa'),
  (43, 'Suba North'), (43, 'Suba South'),
  -- 44 Migori
  (44, 'Rongo'), (44, 'Awendo'), (44, 'Suna East'), (44, 'Suna West'), (44, 'Uriri'), (44, 'Nyatike'),
  (44, 'Kuria West'), (44, 'Kuria East'),
  -- 45 Kisii
  (45, 'Bonchari'), (45, 'South Mugirango'), (45, 'Bomachoge Borabu'), (45, 'Bobasi'), (45, 'Bomachoge Chache'),
  (45, 'Nyaribari Masaba'), (45, 'Nyaribari Chache'), (45, 'Kitutu Chache North'), (45, 'Kitutu Chache South'),
  -- 46 Nyamira
  (46, 'Kitutu Masaba'), (46, 'West Mugirango'), (46, 'North Mugirango'), (46, 'Borabu'),
  -- 47 Nairobi
  (47, 'Westlands'), (47, 'Dagoretti North'), (47, 'Dagoretti South'), (47, 'Lang''ata'), (47, 'Kibra'),
  (47, 'Roysambu'), (47, 'Kasarani'), (47, 'Ruaraka'), (47, 'Embakasi South'), (47, 'Embakasi North'),
  (47, 'Embakasi Central'), (47, 'Embakasi East'), (47, 'Embakasi West'), (47, 'Makadara'), (47, 'Kamukunji'),
  (47, 'Starehe'), (47, 'Mathare')
) AS v (county_id, name)
ON CONFLICT (county_id, name) DO NOTHING;
