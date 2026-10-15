import 'package:africart_core/africart_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'models.dart';

/// The branch the app is working on (null = the vendor's first shop). Remembered on the
/// phone and sent with every request as X-Shop-Id; data screens reload when it changes.
final currentBranchProvider = NotifierProvider<CurrentBranch, String?>(CurrentBranch.new);

class CurrentBranch extends Notifier<String?> {
  static const _key = 'vendor.branch';

  @override
  String? build() {
    Future.microtask(() async {
      final saved = await ref.read(preferenceStoreProvider).read(_key);
      if (saved != null && saved != state) _apply(saved);
    });
    return null;
  }

  void _apply(String? id) {
    final headers = ref.read(apiClientProvider).defaultHeaders;
    if (id == null) {
      headers.remove('X-Shop-Id');
    } else {
      headers['X-Shop-Id'] = id;
    }
    state = id;
  }

  /// Switches to another branch (also used when a notification is about another branch).
  Future<void> select(String? id) async {
    final store = ref.read(preferenceStoreProvider);
    if (id == null) {
      await store.delete(_key);
    } else {
      await store.write(_key, id);
    }
    _apply(id);
  }
}

/// The vendor's application, shop and documents.
final vendorProvider = AsyncNotifierProvider<VendorController, VendorProfile>(VendorController.new);

class VendorController extends AsyncNotifier<VendorProfile> {
  ApiClient get _api => ref.read(apiClientProvider);

  @override
  Future<VendorProfile> build() async {
    // An approval or suspension arrives as a notification: reload the account then.
    final sub = ref.watch(liveClientProvider).notifications.listen((n) {
      if (n.type.startsWith('VENDOR_') || n.type.contains('LOCATION')) ref.invalidateSelf();
    });
    ref.onDispose(sub.cancel);
    ref.watch(currentBranchProvider);
    try {
      return VendorProfile.fromJson((await ref.watch(apiClientProvider).get('/vendors/me')).data);
    } on ApiException catch (e) {
      // A remembered branch that is gone (or not ours): go back to the first shop.
      if (e.status == 403 && ref.read(currentBranchProvider) != null) {
        await ref.read(currentBranchProvider.notifier).select(null);
        return VendorProfile.fromJson((await ref.read(apiClientProvider).get('/vendors/me')).data);
      }
      rethrow;
    }
  }

  Future<String?> setOpen(bool open) async {
    final res = await _api.post('/vendors/me/shop/status', {'isOpen': open});
    state = AsyncData(VendorProfile.fromJson(res.data));
    return res.message;
  }

  Future<void> updateShop(Map<String, Object?> changes) async {
    await _api.patch('/vendors/me/shop', changes);
    ref.invalidateSelf();
  }

  Future<void> uploadImage(String kind, Upload file) async {
    await _api.upload(
      'POST',
      '/vendors/me/shop/$kind',
      files: {
        kind: [(file.bytes, file.name)],
      },
    );
    ref.invalidateSelf();
  }

  Future<void> setHours(List<HoursEntry> hours) async {
    await _api.put('/vendors/me/shop/hours', {'hours': hours.map((h) => h.toJson()).toList()});
    ref.invalidateSelf();
  }

  /// After approval the location is locked; moving needs an admin's approval (business rule).
  Future<String?> requestMove({required GeoPoint point, required String addressText, required String reason}) async {
    final res = await _api.post('/vendors/me/shop/location-change-requests', {
      'lat': point.lat,
      'lng': point.lng,
      'addressText': addressText.trim(),
      'reason': reason.trim(),
    });
    ref.invalidateSelf();
    return res.message;
  }

  /// Re-sends documents after a rejection (the application goes back for review).
  Future<String?> resubmitDocuments(Map<String, Upload> files) async {
    final res = await _api.upload(
      'POST',
      '/vendors/me/documents',
      files: {
        for (final e in files.entries) e.key: [(e.value.bytes, e.value.name)],
      },
    );
    ref.invalidateSelf();
    return res.message;
  }
}

/// Whether a shop name is free (names are unique regardless of letter case).
Future<bool> shopNameAvailable(ApiClient api, String name) async =>
    (await api.get('/vendors/shop-name-availability', query: {'name': name.trim()})).json['available'] == true;

/// Vendor registration: account, shop and documents in one multipart request.
Future<Json> registerVendor(
  ApiClient api, {
  required Map<String, String> fields,
  required Upload idFront,
  required Upload idBack,
  Upload? permit,
  Upload? logo,
}) async {
  final res = await api.upload(
    'POST',
    '/auth/register/vendor',
    fields: {...fields, 'acceptTerms': 'true'},
    files: {
      'nationalIdFront': [(idFront.bytes, idFront.name)],
      'nationalIdBack': [(idBack.bytes, idBack.name)],
      if (permit != null) 'businessPermit': [(permit.bytes, permit.name)],
      if (logo != null) 'logo': [(logo.bytes, logo.name)],
    },
  );
  return res.json;
}

final categoriesProvider = FutureProvider<List<Category>>((ref) async {
  final res = await ref.watch(apiClientProvider).get('/categories');
  return res.list.map(Category.fromJson).toList();
});

// ---- Products ---------------------------------------------------------------------------

final productsProvider = FutureProvider.autoDispose.family<List<VendorProduct>, ({String? status, String? q, bool lowStock})>((
  ref,
  f,
) async {
  ref.watch(currentBranchProvider);
  final res = await ref
      .watch(apiClientProvider)
      .get('/vendors/me/products', query: {'status': f.status, 'q': f.q, 'limit': 50, if (f.lowStock) 'lowStock': 'true'});
  return res.list.map(VendorProduct.fromJson).toList();
});

final productProvider = FutureProvider.autoDispose.family<VendorProduct, String>((ref, id) async {
  ref.watch(currentBranchProvider);
  return VendorProduct.fromJson((await ref.watch(apiClientProvider).get('/vendors/me/products/$id')).json);
});

class ProductsRepository {
  ProductsRepository(this.ref);
  final Ref ref;
  ApiClient get _api => ref.read(apiClientProvider);

  void _refresh([String? id]) {
    ref.invalidate(productsProvider);
    if (id != null) ref.invalidate(productProvider(id));
  }

  Future<VendorProduct> create(Map<String, Object?> body) async {
    final p = VendorProduct.fromJson((await _api.post('/vendors/me/products', body)).json);
    _refresh();
    return p;
  }

  Future<void> update(String id, Map<String, Object?> changes) async {
    await _api.patch('/vendors/me/products/$id', changes);
    _refresh(id);
  }

  Future<void> remove(String id) async {
    await _api.delete('/vendors/me/products/$id');
    _refresh();
  }

  /// Replaces the product's sizes / weights / colours (an empty list turns them off).
  Future<void> setOptions(String id, Map<String, Object?> body) async {
    await _api.put('/vendors/me/products/$id/options', body);
    _refresh(id);
  }

  Future<void> addImages(String id, List<Upload> files) async {
    await _api.upload(
      'POST',
      '/vendors/me/products/$id/images',
      files: {
        'images': [for (final f in files) (f.bytes, f.name)],
      },
    );
    _refresh(id);
  }

  Future<void> removeImage(String id, String imageId) async {
    await _api.delete('/vendors/me/products/$id/images/$imageId');
    _refresh(id);
  }
}

final productsRepositoryProvider = Provider<ProductsRepository>(ProductsRepository.new);

// ---- Orders ------------------------------------------------------------------------------

/// The shop's orders. A new order arrives as a live notification and refreshes the list.
final vendorOrdersProvider = FutureProvider.autoDispose.family<List<VendorOrderSummary>, String?>((ref, status) async {
  ref.watch(currentBranchProvider);
  final sub = ref.watch(liveClientProvider).notifications.listen((_) => ref.invalidateSelf());
  ref.onDispose(sub.cancel);
  final res = await ref.watch(apiClientProvider).get('/vendors/me/orders', query: {'status': status, 'limit': 50});
  return res.list.map(VendorOrderSummary.fromJson).toList();
});

final vendorOrderProvider = FutureProvider.autoDispose.family<VendorOrder, String>((ref, id) async {
  ref.watch(currentBranchProvider);
  final sub = ref.watch(liveClientProvider).notifications.listen((n) {
    if (n.data['orderVendorId'] == id) ref.invalidateSelf();
  });
  ref.onDispose(sub.cancel);
  return VendorOrder.fromJson((await ref.watch(apiClientProvider).get('/vendors/me/orders/$id')).data);
});

class OrdersRepository {
  OrdersRepository(this.ref);
  final Ref ref;

  /// accept, preparing, ready, or reject (with a reason).
  Future<String?> act(String id, String action, {String? reason}) async {
    final res = await ref.read(apiClientProvider).post('/vendors/me/orders/$id/$action', {'reason': ?reason});
    ref.invalidate(vendorOrderProvider(id));
    ref.invalidate(vendorOrdersProvider);
    return res.message;
  }
}

final ordersRepositoryProvider = Provider<OrdersRepository>(OrdersRepository.new);

// ---- Shop colours ------------------------------------------------------------------------

final themeSettingsProvider = FutureProvider.autoDispose<ThemeSettings>((ref) async {
  ref.watch(currentBranchProvider);
  return ThemeSettings.fromJson((await ref.watch(apiClientProvider).get('/vendors/me/theme')).data);
});

class ThemeRepository {
  ThemeRepository(this.ref);
  final Ref ref;
  ApiClient get _api => ref.read(apiClientProvider);

  /// Checks readability without saving.
  Future<ContrastReport> preview(Json body) async =>
      ContrastReport.fromJson((await _api.post('/vendors/me/theme/preview', body)).json['report']);

  /// Saves (the API refuses colours that are hard to read).
  Future<String?> save(Json body) async {
    final res = await _api.put('/vendors/me/theme', body);
    ref.invalidate(themeSettingsProvider);
    ref.invalidate(vendorProvider);
    return res.message;
  }

  Future<String?> reset() async {
    final res = await _api.delete('/vendors/me/theme');
    ref.invalidate(themeSettingsProvider);
    ref.invalidate(vendorProvider);
    return res.message;
  }
}

final themeRepositoryProvider = Provider<ThemeRepository>(ThemeRepository.new);

/// Asks AfriCart for a new branch (it waits for approval). Returns the new branch.
Future<Branch> requestBranch(WidgetRef ref, Map<String, Object?> body) async {
  final res = await ref.read(apiClientProvider).post('/vendors/me/branches', body);
  ref.invalidate(vendorProvider);
  return Branch.fromJson(res.json);
}
