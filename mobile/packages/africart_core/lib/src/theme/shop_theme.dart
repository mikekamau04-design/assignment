import 'package:flutter/material.dart';

import '../models/catalog.dart';

/// Shop colours (spec: vendor theming). One function builds the theme for a shop page, so the
/// seller's preview and the customer's shop page look exactly alike. The API checks
/// readability (contrast) before a theme can be saved; these helpers use the same
/// WCAG formula, so the app and the API agree on which text colour reads best.

/// "#0F7B5F" (or "0F7B5F", "#0F7") -> Color; null if it is not a colour.
Color? hexColor(String? hex) {
  if (hex == null) return null;
  var h = hex.trim().replaceAll('#', '');
  if (h.length == 3) h = h.split('').map((c) => '$c$c').join();
  if (h.length != 6) return null;
  final v = int.tryParse(h, radix: 16);
  return v == null ? null : Color(0xFF000000 | v);
}

/// Color -> "#0F7B5F".
String toHex(Color c) => '#${(c.toARGB32() & 0xFFFFFF).toRadixString(16).padLeft(6, '0').toUpperCase()}';

/// WCAG contrast ratio, 1 (none) to 21 (black on white).
double contrastRatio(Color a, Color b) {
  final la = a.computeLuminance();
  final lb = b.computeLuminance();
  final (hi, lo) = la > lb ? (la, lb) : (lb, la);
  return (hi + 0.05) / (lo + 0.05);
}

/// Black or white, whichever reads better on [background] (the API's rule too).
Color bestTextOn(Color background) =>
    contrastRatio(Colors.white, background) >= contrastRatio(Colors.black, background) ? Colors.white : Colors.black;

/// [base] with a shop's colours. Without a shop theme it is [base] unchanged.
ThemeData shopThemeData(ThemeData base, ShopTheme? t) {
  if (t == null || t.isPlatformDefault) return base;
  final primary = hexColor(t.primaryColor) ?? base.colorScheme.primary;
  final background = hexColor(t.backgroundColor) ?? base.colorScheme.surface;
  final text = hexColor(t.textColor) ?? base.colorScheme.onSurface;
  final accent = hexColor(t.accentColor) ?? base.colorScheme.secondary;
  final soft = hexColor(t.secondaryColor) ?? base.colorScheme.secondaryContainer;
  final button = hexColor(t.buttonColor) ?? primary;
  final brightness = background.computeLuminance() > 0.5 ? Brightness.light : Brightness.dark;

  // Containers (cards, fields) are derived from the shop's colours so nothing clashes,
  // then the shop's exact colours are set on top.
  final scheme = ColorScheme.fromSeed(seedColor: primary, brightness: brightness).copyWith(
    primary: primary,
    onPrimary: bestTextOn(primary),
    secondary: accent,
    onSecondary: bestTextOn(accent),
    tertiary: accent,
    secondaryContainer: soft,
    onSecondaryContainer: text,
    surface: background,
    onSurface: text,
  );
  final buttonStyle = ButtonStyle(
    backgroundColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.disabled) ? null : button),
    foregroundColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.disabled) ? null : bestTextOn(button)),
  );
  return base.copyWith(
    brightness: brightness,
    colorScheme: scheme,
    scaffoldBackgroundColor: background,
    canvasColor: background,
    textTheme: base.textTheme.apply(bodyColor: text, displayColor: text),
    iconTheme: base.iconTheme.copyWith(color: text),
    filledButtonTheme: FilledButtonThemeData(style: (base.filledButtonTheme.style ?? const ButtonStyle()).merge(buttonStyle)),
    chipTheme: base.chipTheme.copyWith(
      backgroundColor: soft,
      labelStyle: TextStyle(color: text),
    ),
  );
}
