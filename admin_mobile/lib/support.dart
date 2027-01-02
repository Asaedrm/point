import 'package:material_ui/material_ui.dart';
import 'package:intl/intl.dart';

import 'api.dart';
import 'style.dart';

typedef Call = Future<Data> Function(String path, [Object? body]);
String stamp(int ms) => DateFormat(
  'd MMM · HH:mm',
  'es_MX',
).format(DateTime.fromMillisecondsSinceEpoch(ms));

class Support extends StatefulWidget {
  const Support({super.key, required this.call, required this.refresh});
  final Call call;
  final Future<void> Function() refresh;
  @override
  State<Support> createState() => _SupportState();
}

class _SupportState extends State<Support> {
  List<Data> rows = [];
  bool busy = false, more = false;
  String? error;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load({bool append = false}) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final data = await widget.call('support/cases', {
        'state': 'open',
        'offset': append ? rows.length : 0,
      });
      if (!mounted) return;
      rows = [if (append) ...rows, ...(data['rows'] as List).cast<Data>()];
      more = data['more'] == true;
    } catch (e) {
      error = problem(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> refresh() async {
    await Future.wait([load(), widget.refresh()]);
  }

  @override
  Widget build(BuildContext context) => RefreshIndicator(
    onRefresh: refresh,
    child: ListView(
      padding: const EdgeInsets.fromLTRB(19, 10, 19, 28),
      physics: const AlwaysScrollableScrollPhysics(),
      children: [
        const Text('Soporte', style: heading),
        const SizedBox(height: 5),
        const Text('Casos abiertos · Bloqueos primero', style: subtle),
        const SizedBox(height: 20),
        if (error != null) ...[
          Warning(error!),
          TextButton(onPressed: load, child: const Text('Reintentar')),
        ],
        if (!busy && error == null && rows.isEmpty)
          const Text('No hay casos abiertos.', style: label),
        for (final row in rows)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Panel(
              child: ListTile(
                contentPadding: const EdgeInsets.all(14),
                trailing: const Icon(Icons.chevron_right),
                title: Text(row['subject'], style: label),
                subtitle: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const SizedBox(height: 6),
                    Text(
                      row['channel'] == 'wallet'
                          ? 'Wallet'
                          : 'App · ${row['branch']}',
                      style: subtle,
                    ),
                    Text(
                      "${row['priority'] == 'blocked' ? 'Bloqueo' : 'Normal'} · ${stamp(row['created'])}",
                      style: subtle.copyWith(
                        color: row['priority'] == 'blocked' ? red : muted,
                      ),
                    ),
                  ],
                ),
                onTap: () async {
                  await Navigator.push(
                    context,
                    MaterialPageRoute(
                      builder: (_) => Thread(call: widget.call, id: row['id']),
                    ),
                  );
                  if (mounted) await refresh();
                },
              ),
            ),
          ),
        if (busy)
          const LinearProgressIndicator()
        else if (more)
          TextButton(
            onPressed: () => load(append: true),
            child: const Text('Ver más casos'),
          ),
      ],
    ),
  );
}

class Thread extends StatefulWidget {
  const Thread({super.key, required this.call, required this.id});
  final Call call;
  final String id;
  @override
  State<Thread> createState() => _ThreadState();
}

class _ThreadState extends State<Thread> {
  final answer = TextEditingController();
  Data? ticket;
  List<Data> messages = [];
  bool busy = false, more = false;
  String? error;
  Data? attempt;

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    answer.dispose();
    super.dispose();
  }

  Future<void> load({bool earlier = false}) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final data = await widget.call('support/thread', {
        'id': widget.id,
        if (earlier) 'before': messages.first['seq'],
      });
      if (!mounted) return;
      if (!earlier) ticket = data['case'];
      messages = [
        ...(data['messages'] as List).cast<Data>(),
        if (earlier) ...messages,
      ];
      more = data['more'] == true;
    } catch (e) {
      error = problem(e);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> send() async {
    final message = answer.text.trim();
    if (busy || ticket == null || message.length < 2) {
      setState(
        () => error = 'Escribe una respuesta de al menos dos caracteres.',
      );
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    if (attempt?['message'] != message ||
        attempt?['version'] != ticket!['version']) {
      attempt = {
        'id': widget.id,
        'requestId': requestId(),
        'version': ticket!['version'],
        'state': 'waiting',
        'message': message,
      };
    }
    try {
      await widget.call('support/reply', attempt);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        setState(() {
          error = problem(e);
          busy = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Caso de soporte'),
      actions: [
        IconButton(
          tooltip: 'Actualizar',
          onPressed: busy ? null : load,
          icon: const Icon(Icons.refresh),
        ),
      ],
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(18),
        children: [
          if (ticket != null) Text(ticket!['subject'], style: label),
          if (more)
            TextButton(
              onPressed: busy ? null : () => load(earlier: true),
              child: const Text('Mensajes anteriores'),
            ),
          for (final message in messages)
            Padding(
              padding: const EdgeInsets.only(top: 14),
              child: Panel(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        "${switch (message['sender']) {
                          'internal' => 'Nota interna',
                          'support' => 'Soporte',
                          'wallet' => 'Wallet',
                          _ => 'Comercio',
                        }} · ${stamp(message['at'])}",
                        style: subtle.copyWith(
                          color: message['sender'] == 'internal' ? red : blue,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        message['message'],
                        style: const TextStyle(fontSize: 16),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          const SizedBox(height: 20),
          if (ticket?['state'] == 'open')
            TextField(
              controller: answer,
              enabled: !busy,
              minLines: 3,
              maxLines: 7,
              maxLength: 1600,
              decoration: const InputDecoration(
                labelText: 'Respuesta pública',
                hintText: 'Evita datos personales y credenciales.',
              ),
            ),
          if (error != null) Warning(error!),
          if (busy)
            const LinearProgressIndicator()
          else if (ticket?['state'] == 'open')
            FilledButton(
              onPressed: send,
              child: const Text('Responder y dejar en espera'),
            )
          else if (ticket != null)
            const Text('Este caso ya no está abierto.'),
        ],
      ),
    ),
  );
}
