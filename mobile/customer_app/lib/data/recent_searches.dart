import 'dart:async';
import 'dart:convert';

import 'package:africart_core/africart_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// What this person searched for recently, newest first. Kept on this phone only
/// (never sent to AfriCart), at most 8, and clearable from the home and search screens.
final recentSearchesProvider = NotifierProvider<RecentSearches, List<String>>(RecentSearches.new);

class RecentSearches extends Notifier<List<String>> {
  static const _key = 'recent_searches';
  static const max = 8;

  @override
  List<String> build() {
    unawaited(_load());
    return const [];
  }

  PreferenceStore get _store => ref.read(preferenceStoreProvider);

  Future<void> _load() async {
    try {
      final raw = await _store.read(_key);
      if (raw == null || !ref.mounted) return;
      state = (jsonDecode(raw) as List).map((e) => '$e').where((e) => e.trim().isNotEmpty).take(max).toList();
    } catch (_) {
      // unreadable: start afresh
    }
  }

  Future<void> _save() => state.isEmpty ? _store.delete(_key) : _store.write(_key, jsonEncode(state));

  /// Remembers a search (2+ characters). The same words in any letter case count once.
  Future<void> add(String query) async {
    final q = query.trim().replaceAll(RegExp(r'\s+'), ' ');
    if (q.length < 2) return;
    state = [q, ...state.where((s) => s.toLowerCase() != q.toLowerCase())].take(max).toList();
    await _save();
  }

  Future<void> remove(String query) async {
    state = state.where((s) => s != query).toList();
    await _save();
  }

  Future<void> clear() async {
    state = const [];
    await _save();
  }
}
