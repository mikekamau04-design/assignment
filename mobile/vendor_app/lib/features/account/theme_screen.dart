import 'dart:async';

import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';
import 'palette.dart';

const _labels = {
  'primaryColor': ('Main colour', 'Header of your shop page'),
  'secondaryColor': ('Soft colour', 'Highlights and chips'),
  'accentColor': ('Accent', 'Ratings and badges'),
  'buttonColor': ('Buttons', '"Add to cart" and other buttons'),
  'textColor': ('Text', 'Product names, prices, descriptions'),
  'backgroundColor': ('Page background', 'Behind your products'),
};

const _contrastNames = {
  'textColor': 'Text',
  'backgroundColor': 'page background',
  'secondaryColor': 'soft colour',
  'buttonColor': 'buttons',
  'accentColor': 'accent',
  'primaryColor': 'main colour',
};

/// The API's tips name colours by their field ("accentColor on backgroundColor is only 2.03:1");
/// say them in plain words ("Accent on page background is only 2.03:1").
String _plainTip(String tip) {
  var out = tip;
  for (final e in _contrastNames.entries) {
    out = out.replaceAll(e.key, e.value);
  }
  return out.isEmpty ? out : '${out[0].toUpperCase()}${out.substring(1)}';
}

/// "textColor on backgroundColor" -> "Text on page background".
String _pairText(String pair) {
  final parts = pair.split(' on ');
  if (parts.length != 2) return pair;
  final a = _contrastNames[parts[0]] ?? parts[0];
  final b = _contrastNames[parts[1]] ?? parts[1];
  return '${a[0].toUpperCase()}${a.substring(1)} on $b';
}

/// The shop's colours: start from a preset, adjust each colour, see the shop page
/// as customers will, and save. AfriCart checks that text stays easy to read; a
/// theme that fails cannot be saved, and the check suggests close colours that pass.
class ThemeScreen extends ConsumerWidget {
  const ThemeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) => Scaffold(
    appBar: AppBar(title: const Text('Shop colours')),
    body: AsyncView(
      value: ref.watch(themeSettingsProvider),
      onRetry: () => ref.invalidate(themeSettingsProvider),
      data: (s) => _Editor(settings: s, key: ValueKey('${s.source}${s.presetId}${s.colors}')),
    ),
  );
}

class _Editor extends ConsumerStatefulWidget {
  const _Editor({super.key, required this.settings});
  final ThemeSettings settings;

  @override
  ConsumerState<_Editor> createState() => _EditorState();
}

class _EditorState extends ConsumerState<_Editor> {
  late int? _presetId = widget.settings.presetId;
  late Map<String, String> _colors = {...widget.settings.colors};
  ContrastReport? _report;
  Object? _error;
  bool _checking = false;
  bool _saving = false;
  bool _dirty = false;
  Timer? _debounce;
  int _checkId = 0;

  ThemeSettings get s => widget.settings;
  ThemePreset? get _preset => s.presets.where((p) => p.id == _presetId).firstOrNull;

  @override
  void initState() {
    super.initState();
    unawaited(_check());
  }

  @override
  void dispose() {
    _debounce?.cancel();
    super.dispose();
  }

  /// The request: the preset, plus only the colours that differ from it
  /// (the API refuses individual colours when AfriCart allows presets only).
  Json _body() {
    final base = _preset?.colors ?? const <String, String>{};
    return {
      'presetId': ?_presetId,
      for (final f in themeFields)
        if (_colors[f] != null && _colors[f] != base[f]) f: _colors[f],
    };
  }

  void _changed() {
    setState(() {
      _dirty = true;
      _error = null;
    });
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 400), () => unawaited(_check()));
  }

  Future<void> _check() async {
    final id = ++_checkId;
    setState(() => _checking = true);
    try {
      final report = await ref.read(themeRepositoryProvider).preview(_body());
      if (mounted && id == _checkId) setState(() => _report = report);
    } catch (e) {
      if (mounted && id == _checkId) setState(() => _error = e);
    } finally {
      if (mounted && id == _checkId) setState(() => _checking = false);
    }
  }

  void _usePreset(ThemePreset p) {
    _presetId = p.id;
    _colors = {...p.colors};
    _changed();
  }

  void _set(String field, String hex) {
    _colors[field] = hex.toUpperCase();
    _changed();
  }

  Future<void> _pick(String field) async {
    final hex = await showDialog<String>(
      context: context,
      builder: (_) => _ColorDialog(title: _labels[field]!.$1, initial: _colors[field] ?? '#FFFFFF'),
    );
    if (hex != null) _set(field, hex);
  }

  Future<void> _save() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final msg = await ref.read(themeRepositoryProvider).save(_body());
      if (mounted) showMessage(context, msg ?? 'Saved. Customers now see your colours.');
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _reset() async {
    if (!await confirm(
      context,
      title: 'Use AfriCart’s colours?',
      message: 'Your shop page goes back to the AfriCart green.',
      confirmLabel: 'Reset',
    )) {
      return;
    }
    try {
      final msg = await ref.read(themeRepositoryProvider).reset();
      if (mounted) showMessage(context, msg ?? 'Reset.');
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final locked = s.disabledByAdmin;
    final r = _report;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
      children: [
        if (locked)
          Card(
            color: AfriCartColors.badBg,
            child: ListTile(
              leading: const Icon(Icons.block_rounded, color: AfriCartColors.bad),
              title: const Text('AfriCart turned off your shop colours', style: TextStyle(fontWeight: FontWeight.w700)),
              subtitle: Text('${s.disabledReason ?? ''}\nCustomers see the AfriCart colours. Contact support to change this.'.trim()),
              isThreeLine: true,
            ),
          ),
        Text('How customers see your shop', style: Theme.of(context).textTheme.titleSmall),
        Gap.s,
        _Preview(colors: _colors, shopName: ref.watch(vendorProvider).value?.shopName ?? 'Your shop'),
        Gap.m,
        _ReadabilityPanel(report: r, checking: _checking, onUse: locked ? null : _set),
        if (!locked) ...[
          SectionHeader('Start from a preset (${s.presets.length})'),
          // Scroll sideways through every preset.
          SizedBox(
            height: 96,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: s.presets.length,
              separatorBuilder: (_, _) => const SizedBox(width: 10),
              itemBuilder: (_, i) {
                final p = s.presets[i];
                return _PresetCard(preset: p, selected: p.id == _presetId && _same(p.colors, _colors), onTap: () => _usePreset(p));
              },
            ),
          ),
          const SectionHeader('Your colours'),
          if (!s.policy.allowCustomColors)
            const Text('AfriCart currently allows the presets only.')
          else
            for (final f in themeFields)
              ListTile(
                contentPadding: EdgeInsets.zero,
                enabled: f != 'backgroundColor' || s.policy.allowBackgroundColor,
                leading: _Swatch(hexColor(_colors[f]) ?? Colors.white, size: 36),
                title: Text(_labels[f]!.$1),
                subtitle: Text(
                  f == 'backgroundColor' && !s.policy.allowBackgroundColor
                      ? 'Fixed by AfriCart'
                      : '${_labels[f]!.$2} · ${_colors[f] ?? ''}',
                ),
                trailing: const Icon(Icons.edit_outlined),
                onTap: () => _pick(f),
              ),
          Gap.m,
          FormErrorBanner(_error),
          PrimaryButton(label: 'Save colours', busy: _saving, onPressed: !_dirty || _checking || r == null || !r.passes ? null : _save),
          if (_dirty && r != null && !r.passes)
            const Padding(
              padding: EdgeInsets.only(top: 6),
              child: Text('Fix the readability problems above to save.', textAlign: TextAlign.center),
            ),
          if (s.custom) TextButton(onPressed: _reset, child: const Text('Use AfriCart’s colours instead')),
        ],
      ],
    );
  }
}

bool _same(Map<String, String> a, Map<String, String> b) => themeFields.every((f) => a[f] == b[f]);

/// A small version of the customer's shop page, with these colours.
class _Preview extends StatelessWidget {
  const _Preview({required this.colors, required this.shopName});
  final Map<String, String> colors;
  final String shopName;

  @override
  Widget build(BuildContext context) {
    final themed = shopThemeData(Theme.of(context), ShopTheme.fromColors(colors));
    final primary = themed.colorScheme.primary;
    final onPrimary = bestTextOn(primary);
    return Theme(
      data: themed,
      child: Card(
        clipBehavior: Clip.antiAlias,
        margin: EdgeInsets.zero,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              color: primary,
              padding: const EdgeInsets.all(16),
              child: Row(
                children: [
                  Icon(Icons.storefront_rounded, color: onPrimary),
                  Gap.s,
                  Expanded(
                    child: Text(
                      shopName,
                      style: TextStyle(color: onPrimary, fontWeight: FontWeight.w800, fontSize: 18),
                    ),
                  ),
                  Icon(Icons.star_rounded, size: 16, color: onPrimary),
                  Text(' 4.7', style: TextStyle(color: onPrimary)),
                ],
              ),
            ),
            Container(
              color: themed.scaffoldBackgroundColor,
              padding: const EdgeInsets.all(16),
              child: Builder(
                builder: (context) {
                  final t = Theme.of(context);
                  return Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Container(
                            width: 56,
                            height: 56,
                            decoration: BoxDecoration(color: t.colorScheme.secondaryContainer, borderRadius: BorderRadius.circular(10)),
                            child: Icon(Icons.shopping_basket_outlined, color: t.colorScheme.onSecondaryContainer),
                          ),
                          Gap.m,
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('Tomatoes 1kg', style: t.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
                                Text('Fresh from Limuru this morning', style: t.textTheme.bodySmall),
                                Text('KES 120', style: t.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w800)),
                              ],
                            ),
                          ),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                            decoration: BoxDecoration(color: t.colorScheme.secondary, borderRadius: BorderRadius.circular(12)),
                            child: Text(
                              'Popular',
                              style: TextStyle(color: t.colorScheme.onSecondary, fontSize: 12, fontWeight: FontWeight.w700),
                            ),
                          ),
                        ],
                      ),
                      Gap.m,
                      FilledButton(onPressed: () {}, child: const Text('Add to cart')),
                    ],
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ReadabilityPanel extends StatelessWidget {
  const _ReadabilityPanel({required this.report, required this.checking, required this.onUse});
  final ContrastReport? report;
  final bool checking;

  /// Applies a suggested colour; null while AfriCart has the theme locked.
  final void Function(String field, String hex)? onUse;

  @override
  Widget build(BuildContext context) {
    final r = report;
    if (r == null) {
      return const ListTile(
        contentPadding: EdgeInsets.zero,
        leading: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
        title: Text('Checking that everything is easy to read…'),
      );
    }
    final failing = r.checks.where((c) => !c.pass && !c.advisory).toList();
    return Card(
      color: r.passes ? AfriCartColors.goodBg : AfriCartColors.badBg,
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  r.passes ? Icons.check_circle_rounded : Icons.error_outline_rounded,
                  color: r.passes ? AfriCartColors.good : AfriCartColors.bad,
                ),
                Gap.s,
                Expanded(
                  child: Text(
                    r.passes ? 'Easy to read' : 'Hard to read: customers may not see your products clearly',
                    style: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                ),
                if (checking) const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
              ],
            ),
            for (final c in failing)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text('${_pairText(c.pair)}: ${c.ratio.toStringAsFixed(1)}:1 (needs ${c.required.toStringAsFixed(1)}:1)'),
              ),
            for (final w in r.warnings)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text('Tip: ${_plainTip(w)}', style: Theme.of(context).textTheme.bodySmall),
              ),
            if (onUse != null)
              for (final e in r.suggestions.entries)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(minimumSize: const Size(0, 40)),
                    onPressed: () => onUse!(e.key, e.value),
                    icon: _Swatch(hexColor(e.value) ?? Colors.white, size: 18),
                    label: Text('Use a readable ${(_labels[e.key]?.$1 ?? e.key).toLowerCase()}: ${e.value}'),
                  ),
                ),
          ],
        ),
      ),
    );
  }
}

/// A preset as a small card: its colours as stripes, and its name.
class _PresetCard extends StatelessWidget {
  const _PresetCard({required this.preset, required this.selected, required this.onTap});
  final ThemePreset preset;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = preset.colors;
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      button: true,
      selected: selected,
      label: 'Preset ${preset.name}',
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: onTap,
        child: Container(
          width: 112,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: selected ? scheme.primary : scheme.outlineVariant, width: selected ? 3 : 1),
          ),
          clipBehavior: Clip.antiAlias,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch, // stripes fill the card's height
                  children: [
                    for (final f in ['primaryColor', 'secondaryColor', 'accentColor', 'backgroundColor'])
                      Expanded(child: ColoredBox(color: hexColor(c[f]) ?? Colors.white)),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 5),
                child: Text(
                  preset.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(fontWeight: selected ? FontWeight.w700 : null),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Swatch extends StatelessWidget {
  const _Swatch(this.color, {this.size = 24});
  final Color color;
  final double size;

  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    decoration: BoxDecoration(
      color: color,
      shape: BoxShape.circle,
      border: Border.all(color: Colors.black26),
    ),
  );
}

/// Many colours to scroll through (families from light to dark), plus a "#RRGGBB"
/// field for an exact brand colour.
class _ColorDialog extends StatefulWidget {
  const _ColorDialog({required this.title, required this.initial});
  final String title;
  final String initial;

  @override
  State<_ColorDialog> createState() => _ColorDialogState();
}

class _ColorDialogState extends State<_ColorDialog> {
  late final _hex = TextEditingController(text: widget.initial);

  @override
  void dispose() {
    _hex.dispose();
    super.dispose();
  }

  Widget _dot(String c) {
    final selected = _hex.text.toUpperCase() == c;
    return Tooltip(
      message: c,
      child: Semantics(
        button: true,
        selected: selected,
        label: 'Colour $c',
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: () => setState(() => _hex.text = c),
          child: Container(
            width: 34,
            height: 34,
            decoration: BoxDecoration(
              color: hexColor(c),
              shape: BoxShape.circle,
              border: Border.all(color: selected ? Colors.black : Colors.black26, width: selected ? 3 : 1),
            ),
            child: selected ? Icon(Icons.check_rounded, size: 18, color: bestOn(hexColor(c)!)) : null,
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final current = hexColor(_hex.text);
    return AlertDialog(
      title: Text(widget.title),
      contentPadding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      content: SizedBox(
        width: 360,
        height: 440,
        child: Column(
          children: [
            Expanded(
              child: ListView(
                children: [
                  for (final (family, shades) in colorFamilies) ...[
                    Padding(
                      padding: const EdgeInsets.only(top: 8, bottom: 4),
                      child: Text(family, style: Theme.of(context).textTheme.labelMedium),
                    ),
                    SizedBox(
                      height: 40,
                      child: ListView.separated(
                        scrollDirection: Axis.horizontal,
                        itemCount: shades.length,
                        separatorBuilder: (_, _) => const SizedBox(width: 8),
                        itemBuilder: (_, i) => Center(child: _dot(shades[i])),
                      ),
                    ),
                  ],
                ],
              ),
            ),
            Gap.s,
            TextField(
              controller: _hex,
              maxLength: 7,
              textCapitalization: TextCapitalization.characters,
              inputFormatters: [FilteringTextInputFormatter.allow(RegExp('[#0-9a-fA-F]'))],
              decoration: InputDecoration(
                labelText: 'Exact colour (#RRGGBB)',
                counterText: '',
                prefixIcon: Padding(padding: const EdgeInsets.all(12), child: _Swatch(current ?? Colors.white, size: 20)),
                errorText: current == null ? 'Like #0F7B5F' : null,
              ),
              onChanged: (_) => setState(() {}),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          style: FilledButton.styleFrom(minimumSize: const Size(0, 44)),
          onPressed: current == null ? null : () => Navigator.pop(context, toHex(current)),
          child: const Text('Use this colour'),
        ),
      ],
    );
  }
}

/// Black or white, whichever reads better on [c] (for the tick on a chosen swatch).
Color bestOn(Color c) => c.computeLuminance() > 0.45 ? Colors.black : Colors.white;
