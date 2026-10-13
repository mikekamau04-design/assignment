import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../theme/africart_theme.dart';

/// A file picked from the camera, gallery or phone storage.
typedef Upload = ({List<int> bytes, String name});

/// A photo from the camera or the gallery. The API re-encodes it and removes
/// hidden metadata (such as GPS position) before storing it.
///
/// [cameraOnly] skips the choice, for photos that must be taken now (a rider's face).
Future<Upload?> pickPhoto(BuildContext context, {bool cameraOnly = false, bool frontCamera = false}) async {
  final source = cameraOnly
      ? ImageSource.camera
      : await showModalBottomSheet<ImageSource>(
          context: context,
          showDragHandle: true,
          builder: (c) => SafeArea(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                ListTile(
                  leading: const Icon(Icons.photo_camera_outlined),
                  title: const Text('Take a photo'),
                  onTap: () => Navigator.pop(c, ImageSource.camera),
                ),
                ListTile(
                  leading: const Icon(Icons.photo_library_outlined),
                  title: const Text('Choose from gallery'),
                  onTap: () => Navigator.pop(c, ImageSource.gallery),
                ),
              ],
            ),
          ),
        );
  if (source == null) return null;
  final x = await ImagePicker().pickImage(
    source: source,
    maxWidth: 2400,
    imageQuality: 90,
    preferredCameraDevice: frontCamera ? CameraDevice.front : CameraDevice.rear,
  );
  if (x == null) return null;
  return (bytes: await x.readAsBytes(), name: x.name);
}

/// A document: a photo or a PDF (permit, licence, logbook). At most 5 MB, as the API allows.
Future<Upload?> pickDocument(BuildContext context) async {
  final f = await FilePicker.pickFile(type: FileType.custom, allowedExtensions: ['jpg', 'jpeg', 'png', 'webp', 'pdf']);
  if (f == null) return null;
  final bytes = await f.readAsBytes();
  if (bytes.length > 5 * 1024 * 1024) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('That file is larger than 5 MB. Choose a smaller one.')));
    }
    return null;
  }
  return (bytes: bytes, name: f.name);
}

/// Shows whether a file was chosen, and lets the person choose or change it.
class FileSlot extends StatelessWidget {
  const FileSlot({super.key, required this.label, required this.file, required this.onPick, this.required = false, this.hint});
  final String label;
  final Upload? file;
  final VoidCallback onPick;
  final bool required;
  final String? hint;

  @override
  Widget build(BuildContext context) => Card(
    child: ListTile(
      leading: Icon(
        file == null ? Icons.upload_file_rounded : Icons.check_circle_rounded,
        color: file == null ? null : AfriCartColors.good,
      ),
      title: Text('$label${required ? '' : ' (optional)'}'),
      subtitle: Text(file?.name ?? hint ?? 'Photo or PDF, up to 5 MB'),
      trailing: TextButton(onPressed: onPick, child: Text(file == null ? 'Choose' : 'Change')),
    ),
  );
}
