import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/rendering.dart';

import '../document.dart';
import '../render.dart';
import '../scope.dart';
import '../theme.dart';

/// `carousel` and its variants (RULEBOOK §14.4, D10).
class JotlCarousel extends StatefulWidget {
  const JotlCarousel({super.key, required this.node});

  final JotlNode node;

  @override
  State<JotlCarousel> createState() => _JotlCarouselState();
}

class _JotlCarouselState extends State<JotlCarousel> {
  final ScrollController _scroll = ScrollController();
  final _ItemOffsets _offsets = _ItemOffsets();
  Timer? _timer;
  int _index = 0;
  Duration? _interval;

  JotlNode get node => widget.node;
  bool get _slideshow => node.variant == 'slideshow';
  int get _count => node.children.length;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_onScroll);
  }

  @override
  void dispose() {
    _timer?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_scroll.hasClients || _offsets.items.isEmpty) return;
    final int i = _nearestItem(_scroll.offset);
    if (i != _index) setState(() => _index = i);
  }

  int _nearestItem(double offset) {
    int best = 0;
    double bestD = double.infinity;
    for (int i = 0; i < _offsets.items.length; i += 1) {
      final double d = (_offsets.items[i] - offset).abs();
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  void _syncTimer(bool auto, Duration interval) {
    if (!auto || _count < 2) {
      _timer?.cancel();
      _timer = null;
      _interval = null;
      return;
    }
    if (_timer != null && _interval == interval) return;
    _timer?.cancel();
    _interval = interval;
    _timer = Timer.periodic(interval, (_) => _go(1, wrap: true));
  }

  void _go(int delta, {bool wrap = false}) {
    if (!mounted || _count == 0) return;
    final bool loop = node.attr('loop', JotlScope.of(context).resolveWidth(context)) == true || wrap;
    int next = _index + delta;
    if (next >= _count) {
      if (!loop) return;
      next = 0;
    } else if (next < 0) {
      if (!loop) return;
      next = _count - 1;
    }
    if (_slideshow) {
      setState(() => _index = next);
      return;
    }
    if (!_scroll.hasClients) return;
    final double max = _scroll.position.maxScrollExtent;
    final double target = node.variant == 'paged'
        ? (_scroll.offset + delta * _scroll.position.viewportDimension).clamp(0.0, max)
        : (next < _offsets.items.length ? _offsets.items[next] : 0.0).clamp(0.0, max);
    _scroll.animateTo(target, duration: const Duration(milliseconds: 350), curve: Curves.easeOutCubic);
  }

  @override
  Widget build(BuildContext context) {
    final JotlScope scope = JotlScope.of(context);
    final JotlTheme theme = scope.theme;
    final double width = scope.resolveWidth(context);
    final Object? interval = node.attr('interval', width);
    _syncTimer(node.attr('auto', width) == true, Duration(milliseconds: interval is num ? interval.round() : 5000));
    final bool controls = node.attr('controls', width) == true;
    final bool indicators = node.attr('indicators', width) == true;
    final List<Widget> items = <Widget>[for (final JotlNode c in node.children) JotlNodeView(node: c)];

    Widget body;
    if (_slideshow) {
      body = GestureDetector(
        onHorizontalDragEnd: (DragEndDetails d) {
          final double v = d.primaryVelocity ?? 0;
          if (v < -100) _go(1);
          if (v > 100) _go(-1);
        },
        child: IndexedStack(index: math.min(_index, math.max(0, _count - 1)), sizing: StackFit.passthrough, children: items),
      );
    } else {
      final Object? itemWidth = node.attr('item-width', width);
      body = SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        controller: _scroll,
        physics: switch (node.variant) {
          'snap' => _SnapPhysics(_offsets),
          'paged' => const PageScrollPhysics(),
          _ => null,
        },
        child: _CarouselRow(
          gap: theme.spacing(node.attr('gap', width)),
          fraction: theme.carouselItemFraction,
          itemWidth: itemWidth is num ? itemWidth.toDouble() : null,
          offsets: _offsets,
          children: items,
        ),
      );
    }

    if (controls && _count > 1) {
      body = Stack(
        alignment: Alignment.center,
        children: <Widget>[
          body,
          Positioned(left: 4, child: _arrow(context, Icons.chevron_left, 'Previous', () => _go(-1))),
          Positioned(right: 4, child: _arrow(context, Icons.chevron_right, 'Next', () => _go(1))),
        ],
      );
    }
    if (indicators && _count > 1) {
      final ColorScheme scheme = Theme.of(context).colorScheme;
      body = Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 8,
        children: <Widget>[
          body,
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            spacing: 6,
            children: <Widget>[
              for (int i = 0; i < _count; i += 1)
                Container(
                  width: i == _index ? 18 : 8,
                  height: 8,
                  decoration: BoxDecoration(
                    color: i == _index ? scheme.primary : scheme.outlineVariant,
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
            ],
          ),
        ],
      );
    }
    return Semantics(container: true, label: 'Carousel, item ${_index + 1} of $_count', child: body);
  }

  Widget _arrow(BuildContext context, IconData icon, String label, VoidCallback onTap) {
    final ColorScheme scheme = Theme.of(context).colorScheme;
    return Material(
      color: scheme.surface.withValues(alpha: 0.85),
      shape: const CircleBorder(),
      elevation: 1,
      child: IconButton(icon: Icon(icon), tooltip: label, onPressed: onTap),
    );
  }
}

/// Start offsets of carousel items, written during layout and read by snapping.
class _ItemOffsets {
  List<double> items = const <double>[];
}

/// Settles on the start of the nearest item in the direction of the fling.
class _SnapPhysics extends ScrollPhysics {
  const _SnapPhysics(this.offsets, {super.parent});

  final _ItemOffsets offsets;

  @override
  _SnapPhysics applyTo(ScrollPhysics? ancestor) => _SnapPhysics(offsets, parent: buildParent(ancestor));

  @override
  Simulation? createBallisticSimulation(ScrollMetrics position, double velocity) {
    if (offsets.items.isEmpty ||
        (velocity <= 0 && position.pixels <= position.minScrollExtent) ||
        (velocity >= 0 && position.pixels >= position.maxScrollExtent)) {
      return super.createBallisticSimulation(position, velocity);
    }
    final double projected = position.pixels + velocity * 0.25;
    double target = offsets.items.first;
    for (final double o in offsets.items) {
      if ((o - projected).abs() < (target - projected).abs()) target = o;
    }
    target = target.clamp(position.minScrollExtent, position.maxScrollExtent);
    if ((target - position.pixels).abs() < toleranceFor(position).distance) return null;
    return ScrollSpringSimulation(spring, position.pixels, target, velocity, tolerance: toleranceFor(position));
  }
}

/// Lays carousel items out in a row: each as wide as its content up to
/// [fraction] of the visible width (or exactly [itemWidth]), all as tall as the tallest (D10).
class _CarouselRow extends MultiChildRenderObjectWidget {
  const _CarouselRow({
    required this.gap,
    required this.fraction,
    required this.itemWidth,
    required this.offsets,
    required super.children,
  });

  final double gap;
  final double fraction;
  final double? itemWidth;
  final _ItemOffsets offsets;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderCarouselRow(MediaQuery.sizeOf(context).width)..configure(this);

  @override
  void updateRenderObject(BuildContext context, _RenderCarouselRow renderObject) {
    renderObject.visibleWidth = MediaQuery.sizeOf(context).width;
    renderObject.configure(this);
  }
}

class _RowParentData extends ContainerBoxParentData<RenderBox> {}

class _RenderCarouselRow extends RenderBox
    with ContainerRenderObjectMixin<RenderBox, _RowParentData>, RenderBoxContainerDefaultsMixin<RenderBox, _RowParentData> {
  _RenderCarouselRow(this.visibleWidth);

  double visibleWidth;
  double _gap = 0;
  double _fraction = 0.85;
  double? _itemWidth;
  _ItemOffsets _offsets = _ItemOffsets();

  void configure(_CarouselRow w) {
    _gap = w.gap;
    _fraction = w.fraction;
    _itemWidth = w.itemWidth;
    _offsets = w.offsets;
    markNeedsLayout();
  }

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _RowParentData) child.parentData = _RowParentData();
  }

  double _widthOf(RenderBox child) {
    if (_itemWidth != null) return _itemWidth!;
    final double cap = visibleWidth * _fraction;
    return math.min(child.getMaxIntrinsicWidth(double.infinity), cap);
  }

  @override
  void performLayout() {
    final List<(RenderBox, double)> items = <(RenderBox, double)>[];
    double height = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      final double w = _widthOf(child);
      child.layout(BoxConstraints(minWidth: w, maxWidth: w), parentUsesSize: true);
      height = math.max(height, child.size.height);
      items.add((child, w));
      child = childAfter(child);
    }
    if (constraints.hasBoundedHeight) height = math.min(height, constraints.maxHeight);
    double x = 0;
    final List<double> offsets = <double>[];
    for (final (RenderBox c, double w) in items) {
      c.layout(BoxConstraints.tight(Size(w, height)));
      (c.parentData! as _RowParentData).offset = Offset(x, 0);
      offsets.add(x);
      x += w + _gap;
    }
    _offsets.items = offsets;
    size = constraints.constrain(Size(items.isEmpty ? 0 : x - _gap, height));
  }

  @override
  double computeMaxIntrinsicHeight(double width) {
    double h = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      h = math.max(h, child.getMaxIntrinsicHeight(_widthOf(child)));
      child = childAfter(child);
    }
    return h;
  }

  @override
  double computeMinIntrinsicHeight(double width) => computeMaxIntrinsicHeight(width);

  @override
  double computeMaxIntrinsicWidth(double height) {
    double w = 0;
    int n = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      w += _widthOf(child);
      n += 1;
      child = childAfter(child);
    }
    return w + _gap * math.max(0, n - 1);
  }

  @override
  double computeMinIntrinsicWidth(double height) => computeMaxIntrinsicWidth(height);

  @override
  Size computeDryLayout(BoxConstraints constraints) =>
      constraints.constrain(Size(computeMaxIntrinsicWidth(double.infinity), computeMaxIntrinsicHeight(double.infinity)));

  @override
  void paint(PaintingContext context, Offset offset) => defaultPaint(context, offset);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) => defaultHitTestChildren(result, position: position);
}
