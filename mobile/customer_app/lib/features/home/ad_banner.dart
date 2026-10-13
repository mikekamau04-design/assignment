import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../data/catalog.dart';

/// County-targeted in-app adverts for one slot, rotating. Never shown during
/// checkout or payment (the API only offers safe slots).
class AdBanner extends ConsumerStatefulWidget {
  const AdBanner({super.key, required this.slot});
  final String slot;

  @override
  ConsumerState<AdBanner> createState() => _AdBannerState();
}

class _AdBannerState extends ConsumerState<AdBanner> {
  final _page = PageController();
  final Set<String> _seen = {};
  Timer? _timer;
  int _index = 0;

  @override
  void dispose() {
    _timer?.cancel();
    _page.dispose();
    super.dispose();
  }

  void _shown(Advertisement ad) {
    if (_seen.add(ad.id)) unawaited(recordAdEvent(ref.read(apiClientProvider), ad, 'IMPRESSION'));
  }

  void _rotate(List<Advertisement> ads) {
    _timer?.cancel();
    if (ads.length < 2) return;
    _timer = Timer.periodic(Duration(seconds: ads[_index].displaySeconds.clamp(3, 15)), (_) {
      if (!_page.hasClients) return;
      _page.animateToPage((_index + 1) % ads.length, duration: const Duration(milliseconds: 400), curve: Curves.easeOut);
    });
  }

  Future<void> _open(Advertisement ad) async {
    unawaited(recordAdEvent(ref.read(apiClientProvider), ad, 'CLICK'));
    final a = ad.action;
    switch (a.type) {
      case 'SHOP' when a.shopSlug != null:
        unawaited(context.push('/shop/${a.shopSlug}'));
      case 'PRODUCT' when a.productId != null:
        unawaited(context.push('/product/${a.productId}'));
      case 'CATEGORY' when a.categoryId != null:
        unawaited(context.push('/category/${a.categoryId}'));
      case 'URL' when a.url != null:
        await launchUrl(Uri.parse(a.url!), mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ads = ref.watch(adsProvider(widget.slot)).value ?? const <Advertisement>[];
    if (ads.isEmpty) return const SizedBox.shrink();
    if (_timer == null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _shown(ads.first);
        _rotate(ads);
      });
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      child: AspectRatio(
        aspectRatio: 2.2,
        child: Stack(
          children: [
            PageView.builder(
              controller: _page,
              itemCount: ads.length,
              onPageChanged: (i) {
                setState(() => _index = i);
                _shown(ads[i]);
                _rotate(ads);
              },
              itemBuilder: (_, i) => Semantics(
                button: true,
                label: 'Advertisement: ${ads[i].title}',
                child: GestureDetector(onTap: () => _open(ads[i]), child: NetImage(ads[i].imageUrl, radius: 14)),
              ),
            ),
            Positioned(
              left: 10,
              top: 10,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(6)),
                child: const Text(
                  'Ad',
                  style: TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w600),
                ),
              ),
            ),
            if (ads.length > 1)
              Positioned(
                bottom: 8,
                left: 0,
                right: 0,
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    for (var i = 0; i < ads.length; i++)
                      Container(
                        width: i == _index ? 16 : 6,
                        height: 6,
                        margin: const EdgeInsets.symmetric(horizontal: 2),
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(alpha: i == _index ? 1 : .6),
                          borderRadius: BorderRadius.circular(3),
                        ),
                      ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
