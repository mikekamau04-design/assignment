import '../theme/africart_theme.dart';

import 'package:flutter/material.dart';

/// Shown while a saved session is restored (usually under a second).
class SplashScreen extends StatelessWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context) => const Scaffold(
    backgroundColor: AfriCartColors.brand,
    body: Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          AfriCartLogo(size: 72, light: true),
          SizedBox(height: 24),
          SizedBox(width: 28, height: 28, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 3)),
        ],
      ),
    ),
  );
}

class AfriCartLogo extends StatelessWidget {
  const AfriCartLogo({super.key, this.size = 48, this.light = false});
  final double size;
  final bool light;

  @override
  Widget build(BuildContext context) {
    final fg = light ? Colors.white : AfriCartColors.brand;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: size,
          height: size,
          decoration: BoxDecoration(color: light ? Colors.white : AfriCartColors.brand, borderRadius: BorderRadius.circular(size * .28)),
          alignment: Alignment.center,
          child: Icon(Icons.shopping_basket_rounded, size: size * .58, color: light ? AfriCartColors.brand : Colors.white),
        ),
        SizedBox(height: size * .2),
        Text(
          'AfriCart',
          style: TextStyle(color: fg, fontSize: size * .42, fontWeight: FontWeight.w800, letterSpacing: -.5),
        ),
      ],
    );
  }
}
