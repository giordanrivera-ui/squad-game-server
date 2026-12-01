import 'package:flutter/material.dart';
import '../socket_service.dart';

class AssignVehicleScreen extends StatelessWidget {
  final Map<String, dynamic> driver;
  final VoidCallback? onAssigned;

  const AssignVehicleScreen({
    super.key,
    required this.driver,
    this.onAssigned,
  });

  static const List<Map<String, dynamic>> _contractOptions = [
    {'hours': 1,  'label': '1 Hour'},
    {'hours': 4,  'label': '4 Hours'},
    {'hours': 8,  'label': '8 Hours'},
    {'hours': 12, 'label': '12 Hours'},
    {'hours': 24, 'label': '1 Day'},
    {'hours': 72, 'label': '3 Days'},
  ];

  Future<void> _selectContractAndAssign(
    BuildContext context,
    Map<String, dynamic> vehicle,
  ) async {
    final int? selectedHours = await showDialog<int>(
      context: context,
      builder: (ctx) {
        final salary = (driver['salary'] as num?)?.toInt() ?? 0;

        return SimpleDialog(
          title: Text('Contract for ${driver['name'] ?? 'Driver'}'),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 0, 24, 12),
              child: Text(
                'Hourly rate: \$$salary\nChoose contract length:',
                style: const TextStyle(fontSize: 15, color: Colors.grey),
              ),
            ),
            for (final option in _contractOptions)
              SimpleDialogOption(
                onPressed: () => Navigator.pop(ctx, option['hours'] as int),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      option['label'] as String,
                      style: const TextStyle(fontSize: 16),
                    ),
                    Text(
                      '\$${salary * (option['hours'] as int)}',
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.bold,
                        color: Colors.green,
                      ),
                    ),
                  ],
                ),
              ),
          ],
        );
      },
    );

    if (selectedHours == null) return;

    SocketService().assignDriverToVehicle(driver, vehicle, selectedHours);
    onAssigned?.call();
    if (context.mounted) Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) {
    final fleet =
        SocketService().statsNotifier.value['taxiFleet'] as List<dynamic>? ??
            [];

    final availableVehicles = fleet.where((v) {
      final vehicle = v as Map<String, dynamic>;
      return (vehicle['assignedDriverName'] == null ||
          vehicle['assignedDriverName'] == '');
    }).toList();

    return Dialog(
      insetPadding: const EdgeInsets.all(24),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
      child: SizedBox(
        width: double.infinity,
        height: MediaQuery.of(context).size.height * 0.75,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.all(20),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    'Assign to ${driver['name'] ?? 'Driver'}',
                    style: const TextStyle(
                        fontSize: 24, fontWeight: FontWeight.bold),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close, size: 28),
                    onPressed: () => Navigator.pop(context),
                  ),
                ],
              ),
            ),
            const Divider(height: 1, thickness: 2),
            Expanded(
              child: availableVehicles.isEmpty
                  ? const Center(
                      child: Text(
                        'No unassigned vehicles in your fleet.\nAssign vehicles from the Garage first!',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 17, color: Colors.grey),
                      ),
                    )
                  : ListView.builder(
                      padding: const EdgeInsets.all(16),
                      itemCount: availableVehicles.length,
                      itemBuilder: (context, index) {
                        final vehicle =
                            availableVehicles[index] as Map<String, dynamic>;
                        return Card(
                          margin: const EdgeInsets.only(bottom: 12),
                          shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(16)),
                          child: ListTile(
                            leading: const Icon(Icons.directions_car,
                                size: 48, color: Colors.blue),
                            title: Text(
                              vehicle['name'] ?? 'Vehicle',
                              style: const TextStyle(
                                  fontWeight: FontWeight.bold, fontSize: 18),
                            ),
                            subtitle: Text(
                              'Power: ${vehicle['power'] ?? 0} • Health: ${vehicle['health'] ?? 100}/100',
                            ),
                            onTap: () =>
                                _selectContractAndAssign(context, vehicle),
                          ),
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