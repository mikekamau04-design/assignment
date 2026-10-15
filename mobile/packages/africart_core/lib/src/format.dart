import 'package:intl/intl.dart';

/// Money from the API is always an integer number of cents (KES 45 = 4500).
String formatKes(int cents) {
  final whole = cents % 100 == 0;
  final f = NumberFormat.currency(locale: 'en_KE', symbol: 'KES ', decimalDigits: whole ? 0 : 2);
  return f.format(cents / 100);
}

/// Kenya is UTC+3 all year (no daylight saving), so Nairobi time never depends on the phone's zone.
DateTime toNairobi(DateTime t) => t.toUtc().add(const Duration(hours: 3));

String formatDateTime(DateTime t) => DateFormat('d MMM yyyy, HH:mm').format(toNairobi(t));
String formatDate(DateTime t) => DateFormat('d MMM yyyy').format(toNairobi(t));
String formatTime(DateTime t) => DateFormat('HH:mm').format(toNairobi(t));

/// "just now", "5 min ago", "3 h ago", or the date.
String timeAgo(DateTime t, {DateTime? now}) {
  final diff = (now ?? DateTime.now()).toUtc().difference(t.toUtc());
  if (diff.inSeconds < 60) return 'just now';
  if (diff.inMinutes < 60) return '${diff.inMinutes} min ago';
  if (diff.inHours < 24) return '${diff.inHours} h ago';
  return formatDate(t);
}

String formatDistance(double km) => km < 1 ? '${(km * 1000).round()} m' : '${km.toStringAsFixed(km < 10 ? 1 : 0)} km';

/// 'PAYMENT_CONFIRMED' -> 'Payment confirmed'
String humanize(String code) {
  final s = code.replaceAll(RegExp(r'[_.-]+'), ' ').toLowerCase().trim();
  return s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);
}

/// A one-hour delivery slot: "Tue 16 Oct, 10:00–11:00" (Nairobi time).
String formatSlot(DateTime start) {
  final s = toNairobi(start);
  final e = toNairobi(start.add(const Duration(hours: 1)));
  return '${DateFormat('EEE d MMM, HH:mm').format(s)}–${DateFormat('HH:mm').format(e)}';
}

/// The Nairobi calendar day, "2026-10-16" (to group or compare days).
String nairobiDay(DateTime t) => DateFormat('yyyy-MM-dd').format(toNairobi(t));

/// "Today", "Tomorrow" or "Thu 17 Oct" for a Nairobi day ("2026-10-17").
String formatDayLabel(String day) {
  if (day == nairobiDay(DateTime.now())) return 'Today';
  if (day == nairobiDay(DateTime.now().add(const Duration(days: 1)))) return 'Tomorrow';
  return DateFormat('EEE d MMM').format(DateTime.parse(day));
}
