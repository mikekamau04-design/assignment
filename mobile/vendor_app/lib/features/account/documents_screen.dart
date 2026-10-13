import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/models.dart';
import '../../data/vendor.dart';

/// The application's status, each document's review, and resubmitting after a rejection.
class DocumentsScreen extends ConsumerStatefulWidget {
  const DocumentsScreen({super.key});

  @override
  ConsumerState<DocumentsScreen> createState() => _DocumentsScreenState();
}

class _DocumentsScreenState extends ConsumerState<DocumentsScreen> {
  final Map<String, Upload> _files = {};
  bool _busy = false;
  Object? _error;

  Future<void> _resubmit() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final msg = await ref.read(vendorProvider.notifier).resubmitDocuments(_files);
      if (!mounted) return;
      setState(_files.clear);
      showMessage(context, msg ?? 'Sent. AfriCart will review your application again.');
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final vendor = ref.watch(vendorProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Application and documents')),
      body: AsyncView(
        value: vendor,
        onRetry: () => ref.invalidate(vendorProvider),
        data: (v) {
          final canResubmit = v.status == 'REJECTED' || v.documents.any((d) => d.reviewStatus == 'REJECTED');
          return FormPage(
            children: [
              StatusChip(v.status, label: vendorStatusText[v.status]),
              if (v.rejectionReason != null) ...[Gap.s, Text('Reason: ${v.rejectionReason}')],
              const SectionHeader('Documents'),
              for (final d in v.documents)
                Card(
                  child: ListTile(
                    leading: const Icon(Icons.description_outlined),
                    title: Text(d.label),
                    subtitle: d.reviewNote == null ? null : Text(d.reviewNote!),
                    trailing: StatusChip(d.reviewStatus),
                  ),
                ),
              if (canResubmit) ...[
                const SectionHeader('Send new documents'),
                FormErrorBanner(_error),
                for (final (field, label) in [
                  ('nationalIdFront', 'National ID (front)'),
                  ('nationalIdBack', 'National ID (back)'),
                  ('businessPermit', 'Business permit'),
                ])
                  FileSlot(
                    label: label,
                    file: _files[field],
                    onPick: () async {
                      final f = await pickDocument(context);
                      if (f != null) setState(() => _files[field] = f);
                    },
                  ),
                Gap.m,
                PrimaryButton(label: 'Send for review', busy: _busy, onPressed: _files.isEmpty ? null : _resubmit),
              ] else
                const Padding(
                  padding: EdgeInsets.only(top: 16),
                  child: Text(
                    'Documents are stored privately. Only AfriCart staff who review applications can open them, and every view is recorded.',
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}
