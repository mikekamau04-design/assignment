import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_exception.dart';
import '../theme/africart_theme.dart';

/// Loading, error and empty states for anything loaded from the API (spec Section 50).
class AsyncView<T> extends StatelessWidget {
  const AsyncView({super.key, required this.value, required this.data, this.onRetry, this.isEmpty, this.empty, this.loading});

  final AsyncValue<T> value;
  final Widget Function(T data) data;
  final VoidCallback? onRetry;
  final bool Function(T data)? isEmpty;
  final Widget? empty;
  final Widget? loading;

  @override
  Widget build(BuildContext context) {
    return switch (value) {
      AsyncData(:final value) when isEmpty != null && isEmpty!(value) => empty ?? const EmptyView(title: 'Nothing here yet'),
      AsyncData(:final value) => data(value),
      AsyncError(:final error) when !value.isLoading => ErrorView(error: error, onRetry: onRetry),
      _ when value.hasValue => data(value.requireValue),
      _ => loading ?? const LoadingView(),
    };
  }
}

class LoadingView extends StatelessWidget {
  const LoadingView({super.key, this.message});
  final String? message;

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(32),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const CircularProgressIndicator(),
          if (message != null) ...[Gap.m, Text(message!, textAlign: TextAlign.center)],
        ],
      ),
    ),
  );
}

class ErrorView extends StatelessWidget {
  const ErrorView({super.key, required this.error, this.onRetry});
  final Object error;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    final e = error is ApiException ? error as ApiException : null;
    final offline = e?.isNetwork ?? false;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(offline ? Icons.wifi_off_rounded : Icons.error_outline_rounded, size: 48, color: AfriCartColors.bad),
            Gap.m,
            Text(
              offline ? 'You are offline' : 'Something went wrong',
              style: Theme.of(context).textTheme.titleMedium,
              textAlign: TextAlign.center,
            ),
            Gap.s,
            Text(errorMessage(error), textAlign: TextAlign.center),
            if (e?.requestId != null) ...[Gap.xs, Text('Reference: ${e!.requestId}', style: Theme.of(context).textTheme.bodySmall)],
            if (onRetry != null && !(e?.isClientError ?? false)) ...[
              Gap.m,
              OutlinedButton.icon(onPressed: onRetry, icon: const Icon(Icons.refresh), label: const Text('Try again')),
            ],
          ],
        ),
      ),
    );
  }
}

class EmptyView extends StatelessWidget {
  const EmptyView({super.key, required this.title, this.message, this.icon = Icons.inbox_outlined, this.action, this.art});
  final String title;
  final String? message;
  final IconData icon;
  final Widget? action;

  /// An illustration from [SpotArt] (e.g. 'cart'); the icon is shown when there is none.
  final String? art;

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(32),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (art != null) SpotArt(art!, size: 160, fallback: icon) else Icon(icon, size: 56, color: Theme.of(context).colorScheme.outline),
          Gap.m,
          Text(title, style: Theme.of(context).textTheme.titleMedium, textAlign: TextAlign.center),
          if (message != null) ...[Gap.s, Text(message!, textAlign: TextAlign.center)],
          if (action != null) ...[Gap.m, action!],
        ],
      ),
    ),
  );
}

/// Shows an API error as a snackbar (for actions, not page loads).
void showError(BuildContext context, Object error) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(errorMessage(error)), backgroundColor: AfriCartColors.bad));
}

void showMessage(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

/// Asks before an action that cannot be undone (spec Section 50: confirmation dialogs).
Future<bool> confirm(
  BuildContext context, {
  required String title,
  required String message,
  String confirmLabel = 'Confirm',
  bool destructive = false,
}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (c) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
        FilledButton(
          style: destructive
              ? FilledButton.styleFrom(backgroundColor: AfriCartColors.bad, minimumSize: const Size(0, 44))
              : FilledButton.styleFrom(minimumSize: const Size(0, 44)),
          onPressed: () => Navigator.pop(c, true),
          child: Text(confirmLabel),
        ),
      ],
    ),
  );
  return ok ?? false;
}

/// AfriCart's illustrations for empty screens: cart, orders, support, shops, search, addresses.
class SpotArt extends StatelessWidget {
  const SpotArt(this.name, {super.key, this.size = 160, this.fallback = Icons.inbox_outlined});
  final String name;
  final double size;
  final IconData fallback;

  @override
  Widget build(BuildContext context) => Image.asset(
    'assets/art/spots/$name.png',
    package: 'africart_core',
    width: size,
    height: size,
    semanticLabel: '',
    excludeFromSemantics: true,
    errorBuilder: (_, _, _) => Icon(fallback, size: size * .35, color: Theme.of(context).colorScheme.outline),
  );
}

/// A category's illustration (round), or its icon for a category added later without one.
class CategoryArt extends StatelessWidget {
  const CategoryArt({super.key, required this.slug, this.size = 56, this.icon = Icons.category_rounded});
  final String slug;
  final double size;
  final IconData icon;

  static const known = {
    'food', 'groceries', 'restaurants', 'hotels', 'electronics', 'fashion', 'beauty-cosmetics', //
    'pharmacy', 'hardware', 'furniture', 'household', 'general-stores', 'automotive', 'other',
  };

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final iconCircle = CircleAvatar(
      radius: size / 2,
      backgroundColor: scheme.primaryContainer,
      child: Icon(icon, size: size * .45, color: scheme.onPrimaryContainer),
    );
    if (!known.contains(slug)) return iconCircle;
    return Image.asset(
      'assets/art/categories/$slug.png',
      package: 'africart_core',
      width: size,
      height: size,
      excludeFromSemantics: true,
      errorBuilder: (_, _, _) => iconCircle,
    );
  }
}
