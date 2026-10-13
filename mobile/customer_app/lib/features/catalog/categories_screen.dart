import 'package:flutter/material.dart';

import 'search_screen.dart';

/// The Categories tab: every category and its subcategories, near the delivery address.
class CategoriesScreen extends StatelessWidget {
  const CategoriesScreen({super.key});

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Categories')),
    body: const AllCategories(),
  );
}
