class SocketEvents {
  static const String register = 'register';
  static const String robBank = 'rob-bank';
  static const String message = 'message';
  static const String chatMessage = 'chat-message';
  static const String blockedPlayers = 'blocked-players';
  static const String time = 'time';
  static const String init = 'init';
  static const String updateStats = 'update-stats';
  static const String onlinePlayers = 'online-players';
  static const String travel = 'travel';
  static const String privateMessage = 'private-message';
  static const String announcement = 'announcement';
  static const String coursesList = 'courses-list';
  static const String requestCourses = 'request-courses';
}

class GameConstants {
  static const String serverUrl = 'https://squad-game-server.onrender.com';
  static const int robCooldownSeconds = 60;
  static const int maxChatMessages = 100;
  // Letters in one message. The server refuses longer ones (chatSafety.js).
  static const int maxChatLength = 300;
  static const int maxPrivateLength = 1000;
}