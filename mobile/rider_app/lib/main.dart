import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'data/location_reporter.dart';
import 'router.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(
    ProviderScope(
      overrides: [appConfigProvider.overrideWithValue(AppConfig.fromEnvironment(AppKind.rider))],
      // Retry only what retrying can fix (network hiccups), never a refusal by the API.
      retry: (count, error) {
        if (error is! ApiException || error.isClientError || count >= 2) return null;
        return Duration(seconds: 1 << count);
      },
      child: const RiderApp(),
    ),
  );
}

class RiderApp extends ConsumerWidget {
  const RiderApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(liveClientProvider); // live delivery requests while signed in
    ref.watch(pushProvider); // phone notifications (when this build has Firebase)
    if (ref.watch(authProvider) is SignedIn) ref.watch(locationReporterProvider); // shares location only while online
    return MaterialApp.router(
      title: 'AfriCart Rider',
      debugShowCheckedModeBanner: false,
      theme: africartTheme(),
      darkTheme: africartTheme(brightness: Brightness.dark),
      themeMode: ref.watch(themeModeProvider), // Light / Dark / System (Account → Appearance)
      routerConfig: ref.watch(routerProvider),
    );
  }
}
