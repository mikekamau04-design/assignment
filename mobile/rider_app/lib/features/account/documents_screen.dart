import 'package:africart_core/africart_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/models.dart';
import '../../data/rider.dart';

/// Verification status, each document's review, and sending new documents
/// (after a rejection, or when a licence or insurance is renewed).
class DocumentsScreen extends ConsumerStatefulWidget {
  const DocumentsScreen({super.key});

  @override
  ConsumerState<DocumentsScreen> createState() => _DocumentsScreenState();
}

class _DocumentsScreenState extends ConsumerState<DocumentsScreen> {
  final Map<String, Upload> _files = {};
  bool _busy = false;
  Object? _error;

  Future<void> _send() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final msg = await ref.read(riderProvider.notifier).sendDocuments(_files);
      if (!mounted) return;
      setState(_files.clear);
      showMessage(context, msg ?? 'Sent. AfriCart will review them.');
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final rider = ref.watch(riderProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Verification and documents')),
      body: AsyncView(
        value: rider,
        onRetry: () => ref.invalidate(riderProvider),
        data: (r) {
          final slots = [
            ('nationalIdFront', 'National ID (front)'),
            ('nationalIdBack', 'National ID (back)'),
            if (r.vehicle.type != 'BICYCLE') ...[
              ('drivingLicence', 'Driving licence'),
              ('vehicleLogbook', 'Vehicle logbook'),
              ('insurance', 'Insurance'),
            ],
          ];
          return FormPage(
            children: [
              StatusChip(r.status, label: riderStatusText[r.status]),
              if (r.rejectionReason != null) ...[Gap.s, Text('Reason: ${r.rejectionReason}')],
              const SectionHeader('Documents'),
              if (r.documents.isEmpty) const Text('No documents on file.'),
              for (final d in r.documents)
                Card(
                  child: ListTile(
                    leading: const Icon(Icons.description_outlined),
                    title: Text(d.label),
                    subtitle: d.reviewNote == null ? null : Text(d.reviewNote!),
                    trailing: StatusChip(d.reviewStatus),
                  ),
                ),
              if (r.status != 'SUSPENDED') ...[
                const SectionHeader('Send new documents'),
                Text(
                  r.rejected
                      ? 'Send clear photos of the documents that were not accepted. Your application goes back for review.'
                      : 'For example a renewed licence or insurance.',
                ),
                Gap.s,
                FormErrorBanner(_error),
                for (final (field, label) in slots)
                  FileSlot(
                    label: label,
                    file: _files[field],
                    onPick: () async {
                      final f = await pickDocument(context);
                      if (f != null) setState(() => _files[field] = f);
                    },
                  ),
                Gap.m,
                PrimaryButton(label: 'Send for review', busy: _busy, onPressed: _files.isEmpty ? null : _send),
              ],
              const Padding(
                padding: EdgeInsets.only(top: 16),
                child: Text(
                  'Documents are stored privately. Only AfriCart staff who verify riders can open them, and every view is recorded.',
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
