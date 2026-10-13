import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Small things this phone remembers (the theme, recent searches). Kept on the device
/// only, never sent to AfriCart.
abstract class PreferenceStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

class DevicePreferenceStore implements PreferenceStore {
  DevicePreferenceStore({FlutterSecureStorage? storage}) : _storage = storage ?? const FlutterSecureStorage();
  final FlutterSecureStorage _storage;

  @override
  Future<String?> read(String key) async {
    try {
      return await _storage.read(key: 'africart.pref.$key');
    } catch (_) {
      return null; // unreadable storage: behave as if nothing was saved
    }
  }

  @override
  Future<void> write(String key, String value) async {
    try {
      await _storage.write(key: 'africart.pref.$key', value: value);
    } catch (_) {
      // not remembered; the choice still applies until the app closes
    }
  }

  @override
  Future<void> delete(String key) async {
    try {
      await _storage.delete(key: 'africart.pref.$key');
    } catch (_) {}
  }
}

/// For tests.
class MemoryPreferenceStore implements PreferenceStore {
  final values = <String, String>{};
  @override
  Future<String?> read(String key) async => values[key];
  @override
  Future<void> write(String key, String value) async => values[key] = value;
  @override
  Future<void> delete(String key) async => values.remove(key);
}

final preferenceStoreProvider = Provider<PreferenceStore>((ref) => DevicePreferenceStore());

// ---- Light / Dark / System ------------------------------------------------------------------

/// The person's choice; System (follow the phone) until they pick one.
final themeModeProvider = NotifierProvider<ThemeModeController, ThemeMode>(ThemeModeController.new);

class ThemeModeController extends Notifier<ThemeMode> {
  static const _key = 'theme_mode';

  @override
  ThemeMode build() {
    unawaited(_load());
    return ThemeMode.system;
  }

  Future<void> _load() async {
    final saved = await ref.read(preferenceStoreProvider).read(_key);
    final mode = ThemeMode.values.where((m) => m.name == saved).firstOrNull;
    if (mode != null && ref.mounted) state = mode;
  }

  Future<void> set(ThemeMode mode) async {
    state = mode;
    final store = ref.read(preferenceStoreProvider);
    if (mode == ThemeMode.system) {
      await store.delete(_key);
    } else {
      await store.write(_key, mode.name);
    }
  }
}

/// "Appearance: Light / Dark / System", for each app's account screen.
class ThemeModeTile extends ConsumerWidget {
  const ThemeModeTile({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mode = ref.watch(themeModeProvider);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.contrast_rounded),
              const SizedBox(width: 16),
              Text('Appearance', style: Theme.of(context).textTheme.titleMedium),
            ],
          ),
          const SizedBox(height: 8),
          SizedBox(
            width: double.infinity,
            child: SegmentedButton<ThemeMode>(
              showSelectedIcon: false,
              segments: const [
                ButtonSegment(value: ThemeMode.light, icon: Icon(Icons.light_mode_outlined), label: Text('Light')),
                ButtonSegment(value: ThemeMode.dark, icon: Icon(Icons.dark_mode_outlined), label: Text('Dark')),
                ButtonSegment(value: ThemeMode.system, icon: Icon(Icons.brightness_auto_outlined), label: Text('System')),
              ],
              selected: {mode},
              onSelectionChanged: (s) => ref.read(themeModeProvider.notifier).set(s.first),
            ),
          ),
        ],
      ),
    );
  }
}
