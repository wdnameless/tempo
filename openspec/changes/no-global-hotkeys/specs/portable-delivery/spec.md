# Delta — portable-delivery

## Added Requirements

### Requirement: REQ-PORTABLE-BUILD
A local unsigned portable ZIP SHALL be produced from a release build without
a version bump (stays 0.29.0): `tempo.exe` + `portable` marker, zipped.

#### Scenario: deliverable
- WHEN the orchestrator runs the local portable pipeline
- THEN `.tmp/tempo-v*-portable-windows.zip` unpacks to a runnable Tempo
  whose hotkey footprint passes the R01–R03 live probes.
