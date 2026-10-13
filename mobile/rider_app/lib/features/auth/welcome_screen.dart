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
                  Gap.s,
                  Text('for riders', style: t.titleMedium),
                  Gap.l,
                  Text(
                    'Deliver when it suits you',
                    style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
                    textAlign: TextAlign.center,
                  ),
                  Gap.m,
                  Text(
                    'Go online, accept the deliveries you want, collect from shops near you and earn for every delivery. '
                    'Withdraw your earnings to M-Pesa.',
                    style: t.bodyLarge,
                    textAlign: TextAlign.center,
                  ),
                  const Spacer(),
                  FilledButton(onPressed: () => context.push('/register'), child: const Text('Become a rider')),
                  Gap.s,
                  OutlinedButton(onPressed: () => context.push('/login'), child: const Text('I already ride for AfriCart')),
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
