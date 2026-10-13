-- =============================================================================
-- Seed 004  Starting categories and subcategories (Section 16)
-- =============================================================================
-- Inserted only if missing: names, order and status edited by admins are kept.

INSERT INTO categories (name, slug, sort_order)
SELECT v.name, v.slug, v.sort_order
FROM (VALUES
  ('Food',               'food',               10),
  ('Groceries',          'groceries',          20),
  ('Restaurants',        'restaurants',        30),
  ('Hotels',             'hotels',             40),
  ('Electronics',        'electronics',        50),
  ('Fashion',            'fashion',            60),
  ('Beauty & Cosmetics', 'beauty-cosmetics',   70),
  ('Pharmacy',           'pharmacy',           80),
  ('Hardware',           'hardware',           90),
  ('Furniture',          'furniture',         100),
  ('Household',          'household',         110),
  ('General Stores',     'general-stores',    120),
  ('Automotive',         'automotive',        130),
  ('Other',              'other',             999)
) AS v (name, slug, sort_order)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO subcategories (category_id, name, slug, sort_order)
SELECT c.id, v.name, v.slug, v.sort_order
FROM (VALUES
  ('food', 'Fast Food', 'fast-food', 1), ('food', 'Bakery & Pastries', 'bakery-pastries', 2),
  ('food', 'Snacks & Sweets', 'snacks-sweets', 3), ('food', 'Drinks & Juices', 'drinks-juices', 4),
  ('food', 'Butchery', 'butchery', 5), ('food', 'Dairy', 'dairy', 6),

  ('groceries', 'Fruits & Vegetables', 'fruits-vegetables', 1), ('groceries', 'Flour, Rice & Grains', 'flour-rice-grains', 2),
  ('groceries', 'Cooking Oil & Essentials', 'cooking-essentials', 3), ('groceries', 'Beverages', 'beverages', 4),
  ('groceries', 'Dairy & Eggs', 'dairy-eggs', 5), ('groceries', 'Baby Products', 'baby-products', 6),

  ('restaurants', 'Kenyan Cuisine', 'kenyan-cuisine', 1), ('restaurants', 'Nyama Choma & Grills', 'nyama-choma-grills', 2),
  ('restaurants', 'Pizza', 'pizza', 3), ('restaurants', 'Chicken', 'chicken', 4),
  ('restaurants', 'International Cuisine', 'international-cuisine', 5), ('restaurants', 'Vegetarian', 'vegetarian', 6),

  ('hotels', 'Breakfast', 'breakfast', 1), ('hotels', 'Lunch & Dinner', 'lunch-dinner', 2),
  ('hotels', 'Takeaway', 'takeaway', 3),

  ('electronics', 'Phones & Tablets', 'phones-tablets', 1), ('electronics', 'Phone Accessories', 'phone-accessories', 2),
  ('electronics', 'Computers & Laptops', 'computers-laptops', 3), ('electronics', 'TV & Audio', 'tv-audio', 4),
  ('electronics', 'Home Appliances', 'home-appliances', 5), ('electronics', 'Gaming', 'gaming', 6),

  ('fashion', 'Men''s Clothing', 'mens-clothing', 1), ('fashion', 'Women''s Clothing', 'womens-clothing', 2),
  ('fashion', 'Children''s Clothing', 'childrens-clothing', 3), ('fashion', 'Shoes', 'shoes', 4),
  ('fashion', 'Bags & Accessories', 'bags-accessories', 5), ('fashion', 'Jewellery & Watches', 'jewellery-watches', 6),

  ('beauty-cosmetics', 'Skincare', 'skincare', 1), ('beauty-cosmetics', 'Hair Care', 'hair-care', 2),
  ('beauty-cosmetics', 'Makeup', 'makeup', 3), ('beauty-cosmetics', 'Fragrances', 'fragrances', 4),
  ('beauty-cosmetics', 'Personal Care', 'personal-care', 5),

  -- Prescription medicines are deliberately absent: they need PPB licensing and pharmacist checks.
  ('pharmacy', 'Over-the-Counter Medicines', 'otc-medicines', 1), ('pharmacy', 'Vitamins & Supplements', 'vitamins-supplements', 2),
  ('pharmacy', 'First Aid', 'first-aid', 3), ('pharmacy', 'Health Devices', 'health-devices', 4),
  ('pharmacy', 'Mother & Baby Care', 'mother-baby-care', 5),

  ('hardware', 'Building Materials', 'building-materials', 1), ('hardware', 'Tools', 'tools', 2),
  ('hardware', 'Plumbing', 'plumbing', 3), ('hardware', 'Electrical', 'electrical', 4), ('hardware', 'Paint', 'paint', 5),

  ('furniture', 'Living Room', 'living-room', 1), ('furniture', 'Bedroom', 'bedroom', 2),
  ('furniture', 'Office', 'office', 3), ('furniture', 'Kitchen & Dining', 'kitchen-dining', 4),
  ('furniture', 'Outdoor', 'outdoor', 5),

  ('household', 'Cleaning Supplies', 'cleaning-supplies', 1), ('household', 'Kitchenware', 'kitchenware', 2),
  ('household', 'Bedding & Linen', 'bedding-linen', 3), ('household', 'Home Decor', 'home-decor', 4),
  ('household', 'Laundry', 'laundry', 5),

  ('general-stores', 'Mini Mart', 'mini-mart', 1), ('general-stores', 'Wholesale', 'wholesale', 2),
  ('general-stores', 'Stationery', 'stationery', 3),

  ('automotive', 'Spare Parts', 'spare-parts', 1), ('automotive', 'Car Accessories', 'car-accessories', 2),
  ('automotive', 'Oils & Lubricants', 'oils-lubricants', 3), ('automotive', 'Motorcycle Parts', 'motorcycle-parts', 4),
  ('automotive', 'Tyres', 'tyres', 5),

  ('other', 'General', 'general', 1)
) AS v (category_slug, name, slug, sort_order)
JOIN categories c ON c.slug = v.category_slug
ON CONFLICT (category_id, slug) DO NOTHING;
