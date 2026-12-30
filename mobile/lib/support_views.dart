import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'store.dart';
import 'support.dart';
import 'theme.dart';

const _gap = SizedBox(height: 14);

class SupportPage extends StatefulWidget {
  final PosSync pos;
  final Future<void> Function()? onRevoked;
  const SupportPage(this.pos, {super.key, this.onRevoked});

  @override
  State<SupportPage> createState() => _SupportPageState();
}

enum _View { inbox, compose, thread }

class _SupportPageState extends State<SupportPage> {
  late SupportDesk desk = SupportDesk(widget.pos);
  final search = TextEditingController();
  final subject = TextEditingController();
  final message = TextEditingController();
  final form = GlobalKey<FormState>();
  final scroll = ScrollController();
  late final Timer poll;
  _View view = _View.inbox;
  SupportInbox? inbox;
  SupportThread? thread;
  String? id, error;
  String state = '', query = '', topic = 'pos';
  late String branch = desk.branch;
  int offset = 0;
  bool busy = false, blocked = false, changed = false;

  @override
  void initState() {
    super.initState();
    load();
    // Only poll the inbox. Reading a thread marks replies as seen.
    poll = Timer.periodic(const Duration(seconds: 45), (_) {
      if (view == _View.inbox &&
          error == null &&
          ModalRoute.of(context)?.isCurrent == true &&
          WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed) {
        load();
      }
    });
  }

  @override
  void dispose() {
    poll.cancel();
    search.dispose();
    subject.dispose();
    message.dispose();
    scroll.dispose();
    super.dispose();
  }

  Future<void> run(
    Future<void> Function() action, {
    bool writing = false,
  }) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
    } catch (e) {
      if (!mounted) return;
      final status = e is PosFailure ? e.status : 502;
      if (status == 401 || status == 403 || status == 404) {
        inbox = null;
        reset();
        if (status == 401 && widget.onRevoked != null && !widget.pos.stopped) {
          final leave = widget.onRevoked!;
          Navigator.of(context).popUntil((route) => route.isFirst);
          await leave();
          return;
        }
      }
      changed = changed || status == 409 && view == _View.thread;
      error = switch (status) {
        401 => 'La sesión venció. Vuelve a ingresar.',
        403 => 'Tu cuenta no tiene acceso a estos casos.',
        404 => 'El caso o la sucursal ya no están disponibles.',
        400 || 413 || 422 => 'Revisa el texto. Omite claves y datos de pago.',
        409 => 'El caso cambió. Actualiza la conversación antes de responder.',
        429 =>
          'Espera un minuto o revisa tus casos abiertos antes de reintentar.',
        412 => const PosFailure(412).toString(),
        _ when writing => 'No se confirmó el envío. Comprueba tu conexión y reintenta con el mismo texto.',
        _ =>
          'No se pudo actualizar. Comprueba tu conexión y vuelve a intentarlo.',
      };
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  void move({bool bottom = false}) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && scroll.hasClients) {
        scroll.jumpTo(bottom ? scroll.position.maxScrollExtent : 0);
      }
    });
  }

  Future<void> load({int? page, String? filter, String? term}) => run(() async {
    final data = await desk.inbox(
      offset: page ?? offset,
      state: filter ?? state,
      search: term ?? query,
    );
    if (!mounted) return;
    inbox = data;
    offset = page ?? offset;
    state = filter ?? state;
    query = term ?? query;
    if (page != null) move();
  });

  void reset() {
    view = _View.inbox;
    id = null;
    thread = null;
    desk = SupportDesk(widget.pos);
    error = null;
    changed = blocked = false;
    subject.clear();
    message.clear();
    branch = desk.branch;
    topic = 'pos';
  }

  Future<void> back() async {
    if (busy) return;
    FocusScope.of(context).unfocus();
    if (message.text.trim().isNotEmpty || subject.text.trim().isNotEmpty) {
      final discard = await showDialog<bool>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: const Text('¿Descartar el borrador?'),
          content: const Text(
            'El texto se perderá al salir. Si no recibiste confirmación, puedes reintentar el mismo envío desde aquí.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog, false),
              child: const Text('Seguir escribiendo'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: const Text('Descartar'),
            ),
          ],
        ),
      );
      if (!mounted || discard != true) return;
    }
    setState(reset);
    move();
    load();
  }

  void open([String? ticket]) {
    if (busy) return;
    FocusScope.of(context).unfocus();
    setState(() {
      id = ticket;
      view = ticket == null ? _View.compose : _View.thread;
      error = null;
    });
    move();
    if (ticket != null) read();
  }

  Future<void> read({bool older = false}) => run(() async {
    final current = thread;
    final result = await desk.thread(
      id!,
      before: older ? current!.messages.first.seq : 0,
    );
    if (!mounted) return;
    if (older) {
      if (result.ticket.version != current!.ticket.version) {
        throw const PosFailure(409);
      }
      thread = (
        ticket: current.ticket,
        messages: [...result.messages, ...current.messages],
        more: result.more,
      );
    } else {
      changed = false;
      thread = result;
      move(bottom: true);
    }
  });

  Future<void> send() async {
    if (busy || changed || !form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    bool saved = false;
    await run(() async {
      final created = view == _View.compose;
      final confirmed = created
          ? await desk.create(
              branchId: branch,
              category: topic,
              subject: subject.text,
              message: message.text,
              blocked: blocked,
            )
          : await desk.reply(thread!.ticket, message.text);
      if (!mounted) return;
      saved = true;
      id = confirmed;
      thread = null;
      message.clear();
      subject.clear();
      if (created) {
        search.clear();
        state = query = '';
        offset = 0;
      }
      view = _View.thread;
    }, writing: true);
    if (!mounted || !saved) return;
    await read();
    if (mounted && error != null && view == _View.thread) {
      setState(
        () =>
            error = 'Se guardó el mensaje. Actualiza para ver la conversación.',
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final listing = view == _View.inbox;
    final composing = view == _View.compose;
    return PopScope(
      canPop: listing,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && !listing) back();
      },
      child: Scaffold(
        appBar: AppBar(
          leading: listing ? null : BackButton(onPressed: back),
          title: Text(switch (view) {
            _View.inbox => 'Soporte',
            _View.compose => 'Nuevo caso',
            _View.thread => 'Conversación',
          }),
          actions: [
            if (!composing)
              IconButton(
                tooltip: 'Actualizar',
                onPressed: busy ? null : () => listing ? load() : read(),
                icon: const Icon(Icons.refresh),
              ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 680),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (busy) const LinearProgressIndicator(),
                  if (error != null)
                    Semantics(
                      liveRegion: true,
                      child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Text(error!, style: context.errorText),
                      ),
                    ),
                  Expanded(
                    child: SingleChildScrollView(
                      controller: scroll,
                      keyboardDismissBehavior:
                          ScrollViewKeyboardDismissBehavior.onDrag,
                      padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (listing) ...cases(context),
                          if (thread != null) ...conversation(context, thread!),
                          if (composing || thread != null)
                            editor(context, composing),
                          if (!busy &&
                              error != null &&
                              (listing && inbox == null ||
                                  view == _View.thread && thread == null))
                            OutlinedButton(
                              onPressed: () => listing ? load() : read(),
                              child: const Text('Reintentar'),
                            ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  List<Widget> cases(BuildContext context) {
    final data = inbox;
    if (data == null) return [];
    void find() => load(page: 0, term: search.text.trim());
    return [
      Text(desk.owner ? 'Casos del negocio' : 'Mis casos', style: bold(23)),
      const SizedBox(height: 4),
      Text(
        desk.owner
            ? 'Todas las sucursales del negocio.'
            : 'Solo verás los casos que abriste en esta sucursal. '
                  'El propietario y soporte también pueden consultarlos.',
        style: context.note,
      ),
      if (data.unread > 0) ...[
        const SizedBox(height: 6),
        Text(
          data.unread == 1
              ? '1 caso sin leer'
              : '${data.unread} casos sin leer',
          style: bold(15, context.accent),
        ),
      ],
      _gap,
      if (data.creationDisabled)
        const Text(
          'La apertura de casos está pausada. Puedes seguir las conversaciones existentes.',
        )
      else
        FilledButton.icon(
          onPressed: busy ? null : () => open(),
          icon: const Icon(Icons.add),
          label: const Text('Nuevo caso'),
        ),
      _gap,
      TextField(
        controller: search,
        maxLength: 100,
        textInputAction: TextInputAction.search,
        onSubmitted: (_) => find(),
        decoration: InputDecoration(
          labelText: 'Buscar casos',
          counterText: '',
          suffixIcon: IconButton(
            tooltip: 'Buscar',
            onPressed: busy ? null : find,
            icon: const Icon(Icons.search),
          ),
        ),
      ),
      const SizedBox(height: 8),
      Wrap(
        spacing: 8,
        children: [
          for (final item in {'': 'Todos', ...supportStates}.entries)
            ChoiceChip(
              label: Text(item.value),
              selected: state == item.key,
              onSelected: busy
                  ? null
                  : (_) => load(
                      page: 0,
                      filter: item.key,
                      term: search.text.trim(),
                    ),
            ),
        ],
      ),
      _gap,
      if (data.cases.isEmpty)
        Text(
          state.isEmpty && query.isEmpty && offset == 0
              ? 'Aún no hay casos.'
              : 'No hay casos para esta búsqueda.',
          style: context.note,
        ),
      for (final ticket in data.cases)
        Card(
          color: context.surface,
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: busy ? null : () => open(ticket.id),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (ticket.unread)
                    Text('Nueva respuesta', style: bold(14, context.accent)),
                  Text(ticket.subject, style: bold(17)),
                  ...details(context, ticket),
                ],
              ),
            ),
          ),
        ),
      if (offset > 0 || data.more)
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          children: [
            if (offset > 0)
              TextButton(
                onPressed: busy ? null : () => load(page: offset - 25),
                child: const Text('Anterior'),
              ),
            if (data.more)
              TextButton(
                onPressed: busy ? null : () => load(page: offset + 25),
                child: const Text('Siguiente'),
              ),
          ],
        ),
    ];
  }

  List<Widget> details(BuildContext context, SupportCase ticket) => [
    const SizedBox(height: 6),
    Text(
      '${ticket.branch} · ${supportTopics[ticket.category]}',
      style: context.note,
    ),
    Text(date(ticket.updated), style: context.small),
    const SizedBox(height: 6),
    Text(
      supportStates[ticket.state]!,
      style: bold(
        15,
        ticket.state == 'resolved' ? context.success : context.accent,
      ),
    ),
    if (ticket.blocked) Text('Operación bloqueada', style: context.alertText),
  ];

  List<Widget> conversation(BuildContext context, SupportThread data) => [
    Text(data.ticket.subject, style: bold(21)),
    ...details(context, data.ticket),
    _gap,
    if (data.more)
      TextButton(
        onPressed: busy || changed ? null : () => read(older: true),
        child: const Text('Ver mensajes anteriores'),
      ),
    for (final item in data.messages)
      Container(
        margin: EdgeInsets.only(
          left: item.fromSupport ? 0 : 22,
          right: item.fromSupport ? 22 : 0,
          bottom: 12,
        ),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: item.fromSupport ? context.pale : context.surface,
          borderRadius: BorderRadius.circular(16),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              item.fromSupport ? 'Soporte' : 'Tu negocio',
              style: bold(14, context.accent),
            ),
            Text(date(item.at), style: context.small),
            const SizedBox(height: 6),
            Text(item.text, style: TextStyle(fontSize: 16, color: context.ink)),
          ],
        ),
      ),
    _gap,
  ];

  Widget selector(
    String label,
    Map<String, String> items,
    String value,
    ValueChanged<String> select,
  ) => DropdownButtonFormField<String>(
    initialValue: value,
    isExpanded: true,
    decoration: InputDecoration(labelText: label),
    items: [
      for (final item in items.entries)
        DropdownMenuItem(
          value: item.key,
          child: Text(item.value, overflow: TextOverflow.ellipsis),
        ),
    ],
    onChanged: busy
        ? null
        : (next) {
            if (next != null) setState(() => select(next));
          },
  );

  Widget editor(BuildContext context, bool composing) => Form(
    key: form,
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (composing) ...[
          if (desk.owner && desk.branches.length > 1)
            selector('Sucursal', desk.branches, branch, (v) => branch = v)
          else
            Text(desk.branches[branch]!, style: bold(19)),
          _gap,
          selector('Tema', supportTopics, topic, (v) => topic = v),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            value: blocked,
            onChanged: busy ? null : (v) => setState(() => blocked = v),
            title: const Text('La operación está bloqueada'),
            subtitle: const Text('Actívalo si no puedes seguir trabajando.'),
          ),
          _gap,
          TextFormField(
            controller: subject,
            readOnly: busy,
            maxLength: 100,
            textCapitalization: TextCapitalization.sentences,
            decoration: const InputDecoration(
              labelText: 'Asunto',
              errorMaxLines: 3,
            ),
            validator: (text) => supportText(text, 4, 100),
          ),
          _gap,
        ],
        TextFormField(
          controller: message,
          readOnly: busy,
          minLines: 3,
          maxLines: 7,
          maxLength: 1600,
          textCapitalization: TextCapitalization.sentences,
          decoration: InputDecoration(
            labelText: composing ? '¿Qué ocurrió?' : 'Respuesta',
            alignLabelWithHint: true,
            errorMaxLines: 3,
          ),
          validator: (text) => supportText(text, composing ? 8 : 2, 1600),
        ),
        Text(
          'Omite contraseñas, códigos, datos personales o bancarios y comprobantes completos.',
          style: context.note,
        ),
        if (!desk.owner)
          Text(
            'El propietario y soporte verán tu mensaje.',
            style: context.note,
          ),
        _gap,
        FilledButton(
          onPressed: busy || changed ? null : send,
          child: Text(
            composing
                ? 'Enviar caso'
                : thread!.ticket.state == 'resolved'
                ? 'Reabrir y responder'
                : 'Enviar respuesta',
          ),
        ),
      ],
    ),
  );
}
