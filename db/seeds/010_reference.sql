-- =====================================================================
-- 010_reference.sql — settings, suppliers and the product catalog.
-- Portable: runs unchanged on PostgreSQL and SQLite.
-- Money is santim (35000 = 350.00 ETB). Stock units are the smallest
-- sellable unit (strip for boxed medicines, piece for retail items).
-- Explicit ids keep demo data stable; the seed runner resets Postgres
-- sequences afterwards.
-- Barcodes use the 200- in-store prefix so they never clash with real EANs;
-- scan-and-replace them with the real ones when you stock the shelf.
-- =====================================================================

INSERT INTO settings (key, value) VALUES
  ('shop_name', 'Betel Pharmacy & Beauty'),
  ('vat_rate_bp', '1500'),
  ('prices_include_vat', '1'),
  ('min_margin_bp', '1000'),
  ('max_staff_push_discount_bp', '2000'),
  ('slow_mover_days', '60'),
  ('default_alert_window_days', '90');

INSERT INTO suppliers (id, name, phone, notes) VALUES
  (1, 'Abyssinia Pharma Wholesale', '+251 11 551 0000', 'Medicines — delivers Tue/Fri'),
  (2, 'Merkato Beauty Distributors', '+251 91 100 0000', 'Cosmetics & baby care — cash or Telebirr'),
  (3, 'Bole Medical Supplies', '+251 11 662 0000', 'Inhalers, gels, OTC');

-- ---------------------------------------------------------------------
-- Medicines (VAT-exempt). units_per_pack = strips per box.
-- columns: id, kind, name, generic_name, category, barcode, pack_unit, base_unit,
--          units_per_pack, sell_price_unit, sell_price_pack, vat_rate_bp,
--          reorder_level, alert_window_days, requires_rx
-- reorder_level 0 = not watched: the owner picks what to watch (Inventory → Low / Missing).
-- ---------------------------------------------------------------------
INSERT INTO products (id, kind, name, generic_name, category, barcode, pack_unit, base_unit,
                      units_per_pack, sell_price_unit, sell_price_pack, vat_rate_bp,
                      reorder_level, alert_window_days, requires_rx) VALUES
  (1,  'medicine', 'Panadol 500mg',            'Paracetamol',                   'Pain & fever',   '2000000000011', 'box', 'strip', 10,  3500,  32000, 0,  0,  60, FALSE),
  (2,  'medicine', 'Amoxil 500mg capsules',    'Amoxicillin',                   'Antibiotic',     '2000000000028', 'box', 'strip', 10,  9000,  85000, 0,  0,  90, TRUE),
  (3,  'medicine', 'Augmentin 625mg',          'Amoxicillin + Clavulanic acid', 'Antibiotic',     '2000000000035', 'box', 'strip', 2,  42000,  82000, 0,  0, 120, TRUE),
  (4,  'medicine', 'Brufen 400mg',             'Ibuprofen',                     'Pain & fever',   '2000000000042', 'box', 'strip', 10,  4000,  38000, 0,  0,  60, FALSE),
  (5,  'medicine', 'Omizac 20mg capsules',     'Omeprazole',                    'Stomach',        '2000000000059', 'box', 'strip', 10,  6000,  56000, 0,  0,  90, FALSE),
  (6,  'medicine', 'Glucophage 500mg',         'Metformin',                     'Diabetes',       '2000000000066', 'box', 'strip', 10,  4500,  43000, 0,  0, 120, TRUE),
  (7,  'medicine', 'Amlodipine 5mg',           'Amlodipine',                    'Blood pressure', '2000000000073', 'box', 'strip', 10,  3000,  28000, 0,  0, 120, TRUE),
  (8,  'medicine', 'Ciprobay 500mg',           'Ciprofloxacin',                 'Antibiotic',     '2000000000080', 'box', 'strip', 10,  7500,  70000, 0,  0,  90, TRUE),
  (9,  'medicine', 'Septrin 480mg',            'Cotrimoxazole',                 'Antibiotic',     '2000000000097', 'box', 'strip', 10,  3000,  28000, 0,  0,  90, TRUE),
  (10, 'medicine', 'Zentel 400mg',             'Albendazole',                   'Deworming',      '2000000000103', 'pc',  'pc',    1,   4500,   4500, 0,  0, 120, FALSE),
  (11, 'medicine', 'ORS sachet (WHO formula)', 'Oral rehydration salts',        'Rehydration',    '2000000000110', 'pc',  'pc',    1,   2500,   2500, 0,  0, 180, FALSE),
  (12, 'medicine', 'Vitamin C 500mg (100 tabs)', 'Ascorbic acid',               'Vitamins',       '2000000000127', 'pc',  'pc',    1,  38000,  38000, 0,  0,  90, FALSE),
  (13, 'medicine', 'Voltaren Emulgel 50g',     'Diclofenac 1% gel',             'Pain & fever',   '2000000000134', 'pc',  'pc',    1,  45000,  45000, 0,  0, 120, FALSE),
  (14, 'medicine', 'Ventolin inhaler 100mcg',  'Salbutamol',                    'Respiratory',    '2000000000141', 'pc',  'pc',    1,  65000,  65000, 0,  0, 120, TRUE),
  (15, 'medicine', 'Zyrtec 10mg',              'Cetirizine',                    'Allergy',        '2000000000158', 'box', 'strip', 10,  5000,  47000, 0,  0,  90, FALSE),
  (16, 'medicine', 'Ferrous + Folic Acid',     'Ferrous sulfate + Folic acid',  'Vitamins',       '2000000000165', 'box', 'strip', 10,  2500,  23000, 0,  0, 120, FALSE);

-- ---------------------------------------------------------------------
-- Cosmetics & personal care (15 % VAT, shelf prices VAT-inclusive)
-- ---------------------------------------------------------------------
INSERT INTO products (id, kind, name, generic_name, category, barcode, pack_unit, base_unit,
                      units_per_pack, sell_price_unit, sell_price_pack, vat_rate_bp,
                      reorder_level, alert_window_days, requires_rx) VALUES
  (17, 'cosmetic', 'Nivea Body Lotion 400ml',          NULL, 'Skin care',  '2000000001018', 'pc', 'pc', 1,  95000,  95000, 1500, 0, 60, FALSE),
  (18, 'cosmetic', 'Vaseline Blue Seal Jelly 250ml',   NULL, 'Skin care',  '2000000001025', 'pc', 'pc', 1,  42000,  42000, 1500, 0, 90, FALSE),
  (19, 'cosmetic', 'Rexona Men Deodorant Spray 150ml', NULL, 'Deodorant',  '2000000001032', 'pc', 'pc', 1,  48000,  48000, 1500, 0, 90, FALSE),
  (20, 'cosmetic', 'Nivea Roll-on Women 50ml',         NULL, 'Deodorant',  '2000000001049', 'pc', 'pc', 1,  39000,  39000, 1500, 0, 90, FALSE),
  (21, 'cosmetic', 'Molfix Diapers Maxi Size 4 (54)',  NULL, 'Baby care',  '2000000001056', 'pc', 'pc', 1, 165000, 165000, 1500, 0, 120, FALSE),
  (22, 'cosmetic', 'Pampers Baby-Dry Size 3 (52)',     NULL, 'Baby care',  '2000000001063', 'pc', 'pc', 1, 195000, 195000, 1500, 0, 120, FALSE),
  (23, 'cosmetic', 'Johnson''s Baby Oil 200ml',        NULL, 'Baby care',  '2000000001070', 'pc', 'pc', 1,  52000,  52000, 1500, 0, 90, FALSE),
  (24, 'cosmetic', 'Dettol Antiseptic Liquid 500ml',   NULL, 'Hygiene',    '2000000001087', 'pc', 'pc', 1,  69000,  69000, 1500, 0, 90, FALSE),
  (25, 'cosmetic', 'Colgate Toothpaste 140g',          NULL, 'Oral care',  '2000000001094', 'pc', 'pc', 1,  22000,  22000, 1500, 0, 90, FALSE),
  (26, 'cosmetic', 'Always Ultra Pads (8)',            NULL, 'Feminine',   '2000000001100', 'pc', 'pc', 1,  18000,  18000, 1500, 0, 90, FALSE),
  (27, 'cosmetic', 'Nice & Lovely Body Lotion 400ml',  NULL, 'Skin care',  '2000000001117', 'pc', 'pc', 1,  52000,  52000, 1500, 0, 60, FALSE),
  (28, 'cosmetic', 'Sunsilk Shampoo 350ml',            NULL, 'Hair care',  '2000000001124', 'pc', 'pc', 1,  48000,  48000, 1500, 0, 90, FALSE),
  (29, 'cosmetic', 'Hand Sanitizer 500ml',             NULL, 'Hygiene',    '2000000001131', 'pc', 'pc', 1,  35000,  35000, 1500, 0, 60, FALSE),
  (30, 'cosmetic', 'Huggies Baby Wipes (56)',          NULL, 'Baby care',  '2000000001148', 'pc', 'pc', 1,  38000,  38000, 1500, 0, 90, FALSE);
