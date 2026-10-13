import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'router.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(
    ProviderScope(
      overrides: [appConfigProvider.overrideWithValue(AppConfig.fromEnvironment(AppKind.customer))],
      // Retry only what retrying can fix (network hiccups), never a refusal by the API.
      retry: (count, error) {
        if (error is ApiException && error.isClientError) return null;
        if (error is! ApiException || count >= 2) return null;
        return Duration(seconds: 1 << count);
      },
      child: const CustomerApp(),
    ),
  );
}

class CustomerApp extends ConsumerWidget {
  const CustomerApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // Keeps the live connection open while someone is signed in.
    ref.watch(liveClientProvider);
    ref.watch(pushProvider); // phone notifications (when this build has Firebase)
    return MaterialApp.router(
      title: 'AfriCart',
      debugShowCheckedModeBanner: false,
      theme: africartTheme(),
      darkTheme: africartTheme(brightness: Brightness.dark),
      themeMode: ref.watch(themeModeProvider), // Light / Dark / System (Account → Appearance)
      routerConfig: ref.watch(routerProvider),
    );
  }
}
