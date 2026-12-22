import 'package:flutter/material.dart';

/// Big picture of a vehicle, used by the operation pop-ups.
/// The motorbike picture is tall with empty space around the bike, so this
/// crops to the bike itself.
class VehicleImage extends StatelessWidget {
  final String name;
  final double? maxHeight;

  const VehicleImage({super.key, required this.name, this.maxHeight});

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      // Leaves room for the text and buttons on short screens
      constraints: BoxConstraints(maxHeight: maxHeight ?? MediaQuery.sizeOf(context).height * 0.38),
      child: AspectRatio(
        aspectRatio: 1.1,
        child: ClipRRect(
          borderRadius: BorderRadius.circular(16),
          child: Image.asset(
            'assets/$name.jpg',
            fit: BoxFit.cover,
            alignment: const Alignment(0, 0.16),
            errorBuilder: (_, __, ___) => Container(
              color: Colors.grey[800],
              child: const Icon(Icons.two_wheeler, size: 90, color: Colors.white54),
            ),
          ),
        ),
      ),
    );
  }
}
