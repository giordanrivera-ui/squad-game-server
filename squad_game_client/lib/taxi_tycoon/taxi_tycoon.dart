import 'package:flutter/material.dart';
import 'garage_screen.dart';
import 'hr_screen.dart';
import '../socket_service.dart';
import 'assign_vehicle_screen.dart';
import '../game_header.dart';
import '../constants.dart';
import 'dart:async';

class TaxiTycoonScreen extends StatefulWidget {
  const TaxiTycoonScreen({super.key});

  @override
  State<TaxiTycoonScreen> createState() => _TaxiTycoonScreenState();
}

class _TaxiTycoonScreenState extends State<TaxiTycoonScreen> {
  final Set<int> _selectedIndices = {};
  final Set<int> _selectedDriverIndices = {};

  String _time = 'Loading...';

  Timer? _jobRefreshTimer;

  @override
  void initState() {
    super.initState();

    // Refresh UI every second so countdowns are live
    _jobRefreshTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });

    SocketService().socket?.on(SocketEvents.time, (data) {
      if (data is String && mounted) {
        setState(() => _time = data);
      }
    });

    SocketService().socket?.on('fleet-result', (data) {
      if (data is Map && mounted) {
        final bool success = data['success'] ?? false;
        final String message = data['message'] ?? 'Operation complete';
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(message),
            backgroundColor: success ? Colors.green : Colors.red,
          ),
        );
      }
    });
  }

  @override
  void dispose() {
    _jobRefreshTimer?.cancel();
    SocketService().socket?.off(SocketEvents.time);
    SocketService().socket?.off('fleet-result');
    super.dispose();
  }

  void _toggleDriverSelection(int index) {
    setState(() {
      if (_selectedDriverIndices.contains(index)) {
        _selectedDriverIndices.remove(index);
      } else {
        _selectedDriverIndices.add(index);
      }
    });
  }

  void _clearDriverSelection() {
    setState(() => _selectedDriverIndices.clear());
  }

  bool _isDriverAssigned(int index) {
    final hired =
        SocketService().statsNotifier.value['hiredDrivers'] as List<dynamic>? ??
            [];
    if (index >= hired.length) return false;
    final driver = hired[index] as Map<String, dynamic>;

    final fleet =
        SocketService().statsNotifier.value['taxiFleet'] as List<dynamic>? ??
            [];
    return fleet.any((v) {
      final vehicle = v as Map<String, dynamic>;
      return (driver['driverId'] != null &&
              vehicle['assignedDriverId'] == driver['driverId']) ||
          (driver['driverId'] == null &&
              vehicle['assignedDriverName'] == driver['name']);
    });
  }

  void _unassignSelectedDriver(String driverName) {
    SocketService().unassignDriverFromVehicle(driverName);
    _clearDriverSelection();
  }

  String _formatContractRemaining(Map<String, dynamic> vehicle) {
    final endTime = (vehicle['contractEndTime'] as num?)?.toInt();
    if (endTime == null) return '';

    final now = SocketService().currentServerTime;
    final remainingMs = endTime - now;

    if (remainingMs <= 0) return 'Contract ended';

    final totalMinutes = (remainingMs / 60000).floor();
    final hours = totalMinutes ~/ 60;
    final minutes = totalMinutes % 60;

    if (hours >= 24) {
      final days = hours ~/ 24;
      final remHours = hours % 24;
      return 'Contract: ${days}d ${remHours}h left';
    }
    if (hours > 0) {
      return 'Contract: ${hours}h ${minutes}m left';
    }
    return 'Contract: ${minutes}m left';
  }

  String _formatStatus(Map<String, dynamic> vehicle) {
    final status = vehicle['status'] as String?;
    final contractEnd = (vehicle['contractEndTime'] as num?)?.toInt();
    final now = SocketService().currentServerTime;

    // Contract has ended but the driver is still finishing the current job
    if (contractEnd != null &&
        now >= contractEnd &&
        status == 'Job ongoing') {
      return 'Finishing last job...';
    }

    return status ?? 'Finding customer';
  }

  String _formatSatisfaction(Map<String, dynamic> driver) {
    final sat = (driver['jobSatisfaction'] as num?)?.toInt() ?? 150;
    return 'Satisfaction: $sat';
  }

  void _showFireConfirmation() {
    final hired =
        SocketService().statsNotifier.value['hiredDrivers'] as List<dynamic>? ??
            [];
    final fleet =
        SocketService().statsNotifier.value['taxiFleet'] as List<dynamic>? ??
            [];

    final selectedDrivers = _selectedDriverIndices
        .map((index) => hired[index] as Map<String, dynamic>)
        .toList();

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(
          _selectedDriverIndices.length > 1
              ? 'Fire Selected Drivers?'
              : 'Fire Driver?',
          style: const TextStyle(fontWeight: FontWeight.bold),
        ),
        content: SizedBox(
          width: double.maxFinite,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: selectedDrivers.map((driver) {
              final bool isAssigned = fleet.any((v) {
                final vehicle = v as Map<String, dynamic>;
                return vehicle['assignedDriverName'] == driver['name'];
              });

              return ListTile(
                leading: const Icon(Icons.person, color: Colors.purple),
                title: Text(driver['name'] ?? 'Unknown Driver'),
                subtitle: Text(
                  'Skill: ${driver['drivingSkill'] ?? 0} • Salary: \$${driver['salary'] ?? 0}\n'
                  'Assigned: ${isAssigned ? 'Yes' : 'No'}',
                ),
              );
            }).toList(),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () {
              Navigator.pop(ctx);
              SocketService().fireDrivers(selectedDrivers);
              _clearDriverSelection();
            },
            style: TextButton.styleFrom(foregroundColor: Colors.red),
            child: const Text('Confirm Fire'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return WillPopScope(
      onWillPop: () async {
        if (_selectedIndices.isNotEmpty || _selectedDriverIndices.isNotEmpty) {
          setState(() {
            _selectedIndices.clear();
            _selectedDriverIndices.clear();
          });
          return false;
        }
        return true;
      },
      child: Scaffold(
        body: Column(
          children: [
            // ==================== GAME HEADER ====================
            GameHeader(
              statsNotifier: SocketService().statsNotifier,
              time: _time,
              onMenuPressed: () => Navigator.pop(context),
            ),

            // TOP SECTION – Two big buttons
            Padding(
              padding: const EdgeInsets.all(24),
              child: Row(
                children: [
                  Expanded(
                    child: _buildBigButton(
                      context,
                      title: "Vehicles",
                      icon: Icons.directions_car,
                      color: Colors.blue,
                      onTap: () => _openGarage(context),
                    ),
                  ),
                  const SizedBox(width: 20),
                  Expanded(
                    child: _buildBigButton(
                      context,
                      title: "HR",
                      icon: Icons.people_alt,
                      color: Colors.purple,
                      onTap: () {
                        showDialog(
                          context: context,
                          barrierDismissible: true,
                          builder: (context) => const HrScreen(),
                        );
                      },
                    ),
                  ),
                ],
              ),
            ),

            const Divider(height: 2, thickness: 2),

            // ==================== DRIVERS SECTION ====================
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 12, 24, 12),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Text('Drivers',
                      style:
                          TextStyle(fontSize: 26, fontWeight: FontWeight.bold)),

                  if (_selectedDriverIndices.isNotEmpty)
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (_selectedDriverIndices.length == 1)
                          GestureDetector(
                            onTap: () {
                              final selectedIndex =
                                  _selectedDriverIndices.first;
                              final hired = SocketService()
                                      .statsNotifier
                                      .value['hiredDrivers'] as List<dynamic>? ??
                                  [];
                              final driver =
                                  hired[selectedIndex] as Map<String, dynamic>;

                              final fleet = SocketService()
                                      .statsNotifier
                                      .value['taxiFleet'] as List<dynamic>? ??
                                  [];

                              bool isAssigned = fleet.any((v) {
                                final vehicle = v as Map<String, dynamic>;
                                return (driver['driverId'] != null &&
                                        vehicle['assignedDriverId'] ==
                                            driver['driverId']) ||
                                    (driver['driverId'] == null &&
                                        vehicle['assignedDriverName'] ==
                                            driver['name']);
                              });

                              if (isAssigned) {
                                _unassignSelectedDriver(driver['name']);
                              } else {
                                showDialog(
                                  context: context,
                                  builder: (_) => AssignVehicleScreen(
                                    driver: driver,
                                    onAssigned: _clearDriverSelection,
                                  ),
                                );
                              }
                            },
                            child: Text(
                              _isDriverAssigned(_selectedDriverIndices.first)
                                  ? 'unassign'
                                  : 'assign vehicle',
                              style: const TextStyle(
                                color: Colors.green,
                                fontWeight: FontWeight.normal,
                                fontSize: 14,
                              ),
                            ),
                          ),

                        if (_selectedDriverIndices.length == 1)
                          const SizedBox(width: 16),

                        GestureDetector(
                          onTap: _showFireConfirmation,
                          child: Text(
                            _selectedDriverIndices.length > 1
                                ? 'fire drivers'
                                : 'fire driver',
                            style: const TextStyle(
                              color: Colors.red,
                              fontWeight: FontWeight.normal,
                              fontSize: 14,
                            ),
                          ),
                        ),
                      ],
                    ),
                ],
              ),
            ),
            Expanded(
              flex: 2,
              child: ValueListenableBuilder<Map<String, dynamic>>(
                valueListenable: SocketService().statsNotifier,
                builder: (context, stats, child) {
                  final hired =
                      stats['hiredDrivers'] as List<dynamic>? ?? [];
                  final fleet =
                      stats['taxiFleet'] as List<dynamic>? ?? [];

                  if (hired.isEmpty) {
                    return const Center(
                      child: Text(
                        'No drivers hired yet.\nScout and hire some!',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 17, color: Colors.grey),
                      ),
                    );
                  }

                  return ListView.builder(
                    padding: const EdgeInsets.all(16),
                    itemCount: hired.length,
                    itemBuilder: (context, index) {
                      final d = hired[index] as Map<String, dynamic>;
                      final bool isSelected =
                          _selectedDriverIndices.contains(index);

                      String? assignedVehicleName;
                      Map<String, dynamic>? assignedVehicle;

                      for (final v in fleet) {
                        final vehicle = v as Map<String, dynamic>;
                        final bool matches =
                            (d['driverId'] != null &&
                                    vehicle['assignedDriverId'] ==
                                        d['driverId']) ||
                                (d['driverId'] == null &&
                                    vehicle['assignedDriverName'] ==
                                        d['name']);

                        if (matches) {
                          assignedVehicleName = vehicle['name'];
                          assignedVehicle = vehicle;
                          break;
                        }
                      }

                      return GestureDetector(
                        onTap: () => _toggleDriverSelection(index),
                        child: Card(
                          margin: const EdgeInsets.only(bottom: 12),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(16),
                            side: isSelected
                                ? const BorderSide(
                                    color: Colors.blue, width: 3)
                                : BorderSide.none,
                          ),
                          color: isSelected
                              ? Colors.blue.withOpacity(0.1)
                              : null,
                          child: Padding(
                            padding: const EdgeInsets.all(16),
                            child: Row(
                              children: [
                                const Icon(Icons.person,
                                    size: 48, color: Colors.purple),
                                const SizedBox(width: 16),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        d['name'] ?? 'Driver',
                                        style: const TextStyle(
                                            fontSize: 20,
                                            fontWeight: FontWeight.bold),
                                      ),
                                      const SizedBox(height: 4),
                                      Text(
                                        'Skill: ${d['drivingSkill'] ?? 0} • Rate: \$${d['salary'] ?? 0}/h • ${_formatSatisfaction(d)}',
                                      ),
                                      const SizedBox(height: 8),

                                      if (assignedVehicleName != null) ...[
                                        Row(
                                          children: [
                                            const Icon(Icons.directions_car,
                                                size: 18,
                                                color: Colors.green),
                                            const SizedBox(width: 6),
                                            Text(
                                              'Assigned to $assignedVehicleName',
                                              style: const TextStyle(
                                                fontSize: 15,
                                                color: Colors.green,
                                                fontWeight: FontWeight.bold,
                                              ),
                                            ),
                                          ],
                                        ),
                                        if (assignedVehicle != null) ...[
                                          const SizedBox(height: 4),
                                          Text(
                                            _formatContractRemaining(
                                                assignedVehicle),
                                            style: const TextStyle(
                                              fontSize: 14,
                                              color: Colors.orange,
                                              fontWeight: FontWeight.bold,
                                            ),
                                          ),
                                          if (_formatStatus(assignedVehicle) ==
                                              'Finishing last job...')
                                            const Padding(
                                              padding: EdgeInsets.only(top: 2),
                                              child: Text(
                                                'Finishing last job...',
                                                style: TextStyle(
                                                  fontSize: 13,
                                                  color: Colors.deepOrange,
                                                  fontWeight: FontWeight.w600,
                                                ),
                                              ),
                                            ),
                                        ],
                                      ] else
                                        const Text(
                                          'No vehicle assigned',
                                          style: TextStyle(
                                              fontSize: 15,
                                              color: Colors.grey),
                                        ),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      );
                    },
                  );
                },
              ),
            ),
            const Divider(height: 2, thickness: 2),

            // ==================== FLEET SECTION ====================
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 12),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Text(
                    'Fleet',
                    style:
                        TextStyle(fontSize: 26, fontWeight: FontWeight.bold),
                  ),
                  if (_selectedIndices.isNotEmpty)
                    GestureDetector(
                      onTap: _showRemoveConfirmation,
                      child: const Text(
                        'remove from fleet',
                        style: TextStyle(
                          color: Colors.red,
                          fontWeight: FontWeight.normal,
                          fontSize: 14,
                        ),
                      ),
                    ),
                ],
              ),
            ),
            Expanded(
              flex: 3,
              child: ValueListenableBuilder<Map<String, dynamic>>(
                valueListenable: SocketService().statsNotifier,
                builder: (context, stats, child) {
                  final fleet =
                      stats['taxiFleet'] as List<dynamic>? ?? [];

                  if (fleet.isEmpty) {
                    return const Center(
                      child: Text(
                        'Your taxi fleet is empty.\nAssign vehicles from the Garage!',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 17, color: Colors.grey),
                      ),
                    );
                  }

                  return ListView.builder(
                    padding: const EdgeInsets.all(16),
                    itemCount: fleet.length,
                    itemBuilder: (context, index) {
                      final v = fleet[index] as Map<String, dynamic>;
                      final bool isSelected =
                          _selectedIndices.contains(index);

                      final String? assignedDriverName =
                          v['assignedDriverName'];

                      final String statusText = _formatStatus(v);
                      final bool isFinishingLastJob =
                          statusText == 'Finishing last job...';
                      final bool isJobOngoing =
                          v['status'] == 'Job ongoing' || isFinishingLastJob;

                      return GestureDetector(
                        onLongPress: () {
                          setState(() {
                            if (isSelected) {
                              _selectedIndices.remove(index);
                            } else {
                              _selectedIndices.add(index);
                            }
                          });
                        },
                        child: Card(
                          elevation: isSelected ? 0 : 6,
                          color: isSelected
                              ? Colors.yellow.withOpacity(0.25)
                              : null,
                          shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(16)),
                          child: Padding(
                            padding: const EdgeInsets.all(16),
                            child: Row(
                              children: [
                                const Icon(Icons.directions_car,
                                    size: 60, color: Colors.blue),
                                const SizedBox(width: 20),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        v['name'] ?? 'Vehicle',
                                        style: const TextStyle(
                                            fontSize: 22,
                                            fontWeight: FontWeight.bold),
                                      ),
                                      const SizedBox(height: 4),
                                      Text(
                                        'Power: ${v['power'] ?? 0} • Defense: ${v['defense'] ?? 0} • Health: ${v['health'] ?? 100}/100',
                                        style: const TextStyle(
                                            fontSize: 15,
                                            color: Colors.grey),
                                      ),
                                      const SizedBox(height: 8),
                                      Text(v['description'] ?? '',
                                          style:
                                              const TextStyle(fontSize: 14)),

                                      if (assignedDriverName != null &&
                                          assignedDriverName.isNotEmpty)
                                        Padding(
                                          padding:
                                              const EdgeInsets.only(top: 12),
                                          child: Column(
                                            crossAxisAlignment:
                                                CrossAxisAlignment.start,
                                            children: [
                                              Row(
                                                children: [
                                                  Icon(
                                                    isJobOngoing
                                                        ? Icons.work
                                                        : Icons.search,
                                                    size: 18,
                                                    color: isJobOngoing
                                                        ? Colors.orange
                                                        : Colors.green,
                                                  ),
                                                  const SizedBox(width: 6),
                                                  Text(
                                                    statusText,
                                                    style: TextStyle(
                                                      fontSize: 15,
                                                      color: isJobOngoing
                                                          ? Colors.orange
                                                          : Colors.green,
                                                      fontWeight:
                                                          FontWeight.bold,
                                                    ),
                                                  ),
                                                ],
                                              ),

                                              // Contract remaining
                                              if (v['contractEndTime'] != null)
                                                Padding(
                                                  padding:
                                                      const EdgeInsets.only(
                                                          top: 4),
                                                  child: Text(
                                                    _formatContractRemaining(v),
                                                    style: const TextStyle(
                                                      fontSize: 14,
                                                      color: Colors.orange,
                                                      fontWeight:
                                                          FontWeight.bold,
                                                    ),
                                                  ),
                                                ),

                                              // Live Job Countdown
                                              if (isJobOngoing &&
                                                  v['jobEndTime'] != null)
                                                Builder(
                                                  builder: (context) {
                                                    final now = SocketService()
                                                        .currentServerTime;
                                                    final endTime =
                                                        (v['jobEndTime']
                                                                as num?)
                                                            ?.toInt() ??
                                                            0;
                                                    final remainingMs =
                                                        endTime - now;

                                                    if (remainingMs <= 0) {
                                                      return const SizedBox
                                                          .shrink();
                                                    }

                                                    final minutes =
                                                        (remainingMs /
                                                                60000)
                                                            .floor();
                                                    final seconds =
                                                        ((remainingMs %
                                                                    60000) /
                                                                1000)
                                                            .floor();

                                                    return Padding(
                                                      padding:
                                                          const EdgeInsets
                                                              .only(top: 4),
                                                      child: Text(
                                                        'Job ends in ${minutes}m ${seconds}s',
                                                        style:
                                                            const TextStyle(
                                                          fontSize: 14,
                                                          color:
                                                              Colors.orange,
                                                          fontWeight:
                                                              FontWeight
                                                                  .bold,
                                                        ),
                                                      ),
                                                    );
                                                  },
                                                ),
                                            ],
                                          ),
                                        ),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      );
                    },
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  void _showRemoveConfirmation() {
    final selectedCount = _selectedIndices.length;

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Remove from Fleet?'),
        content: Text(
          'Are you sure you want to remove $selectedCount vehicle${selectedCount == 1 ? '' : 's'} from your fleet?\n\n'
          'They will be moved back to your inventory.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () {
              Navigator.pop(ctx);
              _performRemoveFromFleet();
            },
            style: TextButton.styleFrom(foregroundColor: Colors.red),
            child: const Text('Remove'),
          ),
        ],
      ),
    );
  }

  void _performRemoveFromFleet() {
    final stats = SocketService().statsNotifier.value;
    final fleet = stats['taxiFleet'] as List<dynamic>? ?? [];

    final vehiclesToRemove = _selectedIndices
        .map((index) {
          final v = fleet[index] as Map<String, dynamic>;
          return {
            'name': v['name'],
            'power': v['power'],
            'health': v['health'] ?? 100,
          };
        })
        .toList();

    if (vehiclesToRemove.isEmpty) return;

    SocketService().removeFromFleet(vehiclesToRemove);
    setState(() => _selectedIndices.clear());

    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('Removing vehicles from fleet...'),
        backgroundColor: Colors.orange,
      ),
    );
  }

  Widget _buildBigButton(
    BuildContext context, {
    required String title,
    required IconData icon,
    required Color color,
    required VoidCallback onTap,
  }) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        height: 100,
        decoration: BoxDecoration(
          gradient: LinearGradient(colors: [color, color.withOpacity(0.8)]),
          borderRadius: BorderRadius.circular(24),
          boxShadow: [
            BoxShadow(
                color: color.withOpacity(0.4),
                blurRadius: 20,
                offset: const Offset(0, 10)),
          ],
        ),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, size: 52, color: Colors.white),
            const SizedBox(height: 6),
            Text(title,
                style: const TextStyle(
                    fontSize: 22,
                    fontWeight: FontWeight.bold,
                    color: Colors.white)),
          ],
        ),
      ),
    );
  }

  void _openGarage(BuildContext context) {
    showDialog(
      context: context,
      barrierDismissible: true,
      builder: (context) => const GarageScreen(),
    );
  }
}