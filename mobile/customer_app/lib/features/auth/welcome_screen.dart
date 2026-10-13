import '../../data/google_sign_in.dart';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

class WelcomeScreen extends StatelessWidget {
  const WelcomeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 480),
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                children: [
                  const Spacer(),
                  const AfriCartLogo(size: 80),
                  Gap.l,
                  Text(
                    'Shops near you, delivered in one trip',
                    style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
                    textAlign: TextAlign.center,
                  ),
                  Gap.m,
                  Text(
                    'Order from several shops within 50 km in one checkout. One rider collects everything and brings it to you. Pay with M-Pesa.',
                    style: t.bodyLarge,
                    textAlign: TextAlign.center,
                  ),
                  const Spacer(),
                  FilledButton(onPressed: () => context.push('/register'), child: const Text('Create an account')),
                  Gap.s,
                  OutlinedButton(onPressed: () => context.push('/login'), child: const Text('I already have an account')),
                  Gap.s,
                  const GoogleSignInButton(),
                  Gap.m,
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
