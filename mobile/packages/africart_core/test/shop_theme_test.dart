import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('colours parse and print as #RRGGBB', () {
    expect(hexColor('#0f7b5f'), const Color(0xFF0F7B5F));
    expect(hexColor('0F7'), const Color(0xFF00FF77));
    expect(hexColor('nope'), isNull);
    expect(toHex(const Color(0xFF0F7B5F)), '#0F7B5F');
  });

  test('contrast and the readable text colour follow WCAG, like the API', () {
    expect(contrastRatio(Colors.black, Colors.white), closeTo(21, 0.01));
    expect(contrastRatio(hexColor('#CCCCCC')!, Colors.white), closeTo(1.61, 0.01)); // the API's example
    expect(bestTextOn(hexColor('#0F7B5F')!), Colors.white);
    expect(bestTextOn(hexColor('#FFE600')!), Colors.black); // the API picks black on this yellow too
  });

  test('a shop theme sets the page, text and button colours; the default leaves AfriCart colours', () {
    final base = africartTheme();
    expect(shopThemeData(base, null), same(base));
    expect(shopThemeData(base, const ShopTheme(isPlatformDefault: true)), same(base));
    final t = shopThemeData(
      base,
      const ShopTheme(primaryColor: '#7B1FA2', buttonColor: '#FFE600', textColor: '#111111', backgroundColor: '#FFF8E1'),
    );
    expect(t.colorScheme.primary, const Color(0xFF7B1FA2));
    expect(t.scaffoldBackgroundColor, const Color(0xFFFFF8E1));
    expect(t.textTheme.bodyMedium?.color, const Color(0xFF111111));
    expect(t.filledButtonTheme.style?.backgroundColor?.resolve({}), const Color(0xFFFFE600));
    expect(t.filledButtonTheme.style?.foregroundColor?.resolve({}), Colors.black);
  });
}
