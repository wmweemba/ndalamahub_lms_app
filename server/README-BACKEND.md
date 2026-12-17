# NdalamaHub Backend API

A comprehensive loan management system backend built with Node.js, Express, MongoDB, and server-side session authentication. This API provides role-based access control for managing users, companies, loans, and financial operations in a multi-tenant environment.

## 🚀 Features

- **Session Authentication & Authorization**: Server-side sessions (express-session + connect-mongo) in an httpOnly cookie, with role hierarchy
- **Multi-Tenant Architecture**: Support for lender companies and their employer clients
- **Comprehensive Loan Management**: Full lifecycle from application to repayment
- **Role-Based Access Control**: 6 distinct user roles with specific permissions
- **Real-Time Dashboard Analytics**: Role-specific dashboard statistics
- **Advanced Reporting**: Detailed reports with filtering and export capabilities
- **User Management**: Complete CRUD operations with company-based restrictions
- **Security Features**: Password hashing, rate limiting, input validation

## 📋 Prerequisites

- **Node.js** (v16 or higher)
- **MongoDB** (v4.4 or higher)
- **pnpm** (v7 or higher)

## ⚡ Quick Start

### 1. Install Dependencies

```bash
cd server
pnpm install
```

### 2. Environment Configuration

Create a `.env` file in the server directory:

```env
# Server Configuration
PORT=5000
NODE_ENV=development

# MongoDB Configuration
MONGODB_URI=mongodb://localhost:27017/ndalamahub
# Or use MongoDB Atlas:
# MONGODB_URI=mongodb+srv://username:password@cluster.mongodb.net/ndalamahub

# Session Configuration (required; server exits at boot if missing)
SESSION_SECRET=change-me-to-a-long-random-string

# Origins allowed to call the API with the session cookie
CORS_ORIGIN=http://localhost:5173
APP_URL=http://localhost:5173

# Optional: Email for password reset (Resend). Unset RESEND_API_KEY = sending no-ops with a warning
RESEND_API_KEY=
FROM_EMAIL=support@example.com
FROM_NAME=NdalamaHub
OWNER_ALERT_EMAIL=

# Optional: Telegram alerts
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=

# Optional: File Upload Configuration
UPLOAD_PATH=./uploads
MAX_FILE_SIZE=5242880
```

### 3. Database Setup & Seeding

```bash
# Start MongoDB service (if running locally)
# On Windows: net start MongoDB
# On Mac/Linux: sudo systemctl start mongod

# Seed the database with initial data
pnpm run seed
```

### 4. Start the Server

```bash
# Development mode with auto-restart
pnpm run dev

# Production mode
pnpm start
```

The server will start on `http://localhost:5000`

## 🏗️ Architecture Overview

### Directory Structure

```
server/
├── config/
│   └── db.js                 # MongoDB connection configuration
├── constants/
│   └── roles.js              # Role definitions and constants
├── middleware/
│   └── auth.js               # Authentication and authorization middleware
├── models/
│   ├── User.js               # User model schema
│   ├── Company.js            # Company model schema
│   └── Loan.js               # Loan model schema
├── routes/
│   ├── auth.js               # Authentication endpoints
│   ├── users.js              # User management endpoints
│   ├── companies.js          # Company management endpoints
│   ├── loans.js              # Loan management endpoints
│   ├── dashboard.js          # Dashboard analytics endpoints
│   ├── reports.js            # Reporting endpoints
│   └── system.js             # System administration endpoints
├── utils/
│   ├── auth.js               # Authentication utilities
│   ├── seeder.js             # Database seeding utilities
│   └── seedSuperUser.js      # Initial platform admin creation
├── package.json              # Dependencies and scripts
├── server.js                 # Main application entry point
└── README.md                 # This file
```

## 👥 User Roles & Permissions

The system implements a hierarchical role-based access control with 6 distinct roles:

### Role Hierarchy (Highest to Lowest)

1. **Platform Admin** (`platform_admin`) - Level 5
   - Nexus-level administration across all lender tenants
   - Configure platform settings and per-lender billing
   - Passes every role check

2. **Lender Admin** (`lender_admin`) - Level 4
   - Manage one lender: products, staff, employer clients
   - Disburse loans, record repayments, mark defaults

3. **Lender Officer** (`lender_officer`) - Level 3
   - Process applications and record repayments
   - Approves direct loans only

4. **Employer Admin** (`employer_admin`) - Level 2
   - Run an employer account and its users
   - Access company-wide reports

5. **Employer HR** (`employer_hr`) - Level 1
   - Review employee loan applications
   - Read-only on repayment data

6. **Borrower** (`borrower`) - Level 0
   - Apply for loans (NRC required, unique per company; email optional)
   - View own loan status and repay

### Permission Matrix

| Action | Platform Admin | Lender Admin | Lender Officer | Employer Admin | Employer HR | Borrower |
|--------|----------------|--------------|----------------|----------------|-------------|----------|
| Manage Users | ✅ All | ✅ Lender scope | ❌ | ✅ Company scope | ✅ Company scope | ❌ |
| Submit Loans | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |
| Approve/Reject Loans | ✅ | ✅ | ✅ (direct loans) | ✅ | ✅ | ❌ |
| Disburse Loans | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| Record Repayments | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| Access Reports | ✅ All | ✅ Portfolio | ✅ Portfolio | ✅ Company | ✅ Limited | ❌ |
| System Settings | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |

Exact guards live in `server/routes/*` (`authorize` / `authorizeMinRole`) and tenant scoping in `server/utils/tenantScope.js`.

## 🔐 Authentication & Security

### Session Cookie

Authentication uses server-side sessions (`express-session` + `connect-mongo`, stored in the `sessions` collection). `POST /api/auth/login` regenerates the session and sets an httpOnly cookie named `ndalamahub.sid` (`secure` in production, `sameSite: 'lax'`, rolling ~24h idle expiry, 7-day absolute cap). No token is returned in the response body and none is stored in the browser. The user is reloaded from the database on every request, so deactivating a user takes effect on their very next request. JWT is not used and there is no refresh endpoint.

Unsafe-method requests (POST/PUT/PATCH/DELETE) whose `Origin` header does not match `CORS_ORIGIN` / `APP_URL` are rejected. Clients must send credentials on every request.

### Frontend Integration Guidelines

#### 1. Authentication Flow

```javascript
// Login request: the server sets the httpOnly session cookie
const loginResponse = await fetch('http://localhost:5000/api/auth/login', {
  method: 'POST',
  credentials: 'include',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    username: 'your_username',
    password: 'your_password'
  })
});

const { user } = await loginResponse.json();
// Keep the user in memory (e.g. React state). On a page refresh, call GET /auth/me to rehydrate.
```

#### 2. Making Authenticated Requests

```javascript
// The browser attaches the session cookie; no Authorization header is needed
const response = await fetch('http://localhost:5000/api/loans', {
  method: 'GET',
  credentials: 'include',
  headers: {
    'Content-Type': 'application/json',
  }
});

const data = await response.json();
```

#### 3. Error Handling

```javascript
const handleApiResponse = async (response) => {
  if (!response.ok) {
    if (response.status === 401) {
      // Session expired or invalid - redirect to login
      window.location.href = '/login';
      return;
    }
    
    const errorData = await response.json();
    throw new Error(errorData.message || 'API request failed');
  }
  
  return await response.json();
};
```

#### 4. Role-Based UI Components

```javascript
// Example utility function for role checking
// currentUser comes from the login response or GET /auth/me, held in memory
let currentUser = null;
const getCurrentUser = () => currentUser;

const hasPermission = (requiredRole) => {
  const user = getCurrentUser();
  if (!user) return false;
  
  const roleHierarchy = {
    'platform_admin': 5,
    'lender_admin': 4,
    'lender_officer': 3,
    'employer_admin': 2,
    'employer_hr': 1,
    'borrower': 0
  };
  
  return roleHierarchy[user.role] >= roleHierarchy[requiredRole];
};

// Usage in React components
const CanManageUsers = ({ children }) => {
  return hasPermission('employer_hr') ? children : null;
};
```

## 📡 API Endpoints Reference

### Base URL
```
http://localhost:5000/api
```

### 🔑 Authentication Routes (`/api/auth`)

| Method | Endpoint | Access | Description |
|--------|----------|--------|-------------|
| POST | `/auth/login` | Public | User login with username/password |
| POST | `/auth/forgot-password` | Public | Request password reset |
| POST | `/auth/reset-password` | Public | Reset password with emailed reset token |
| POST | `/auth/change-password` | Private | Change own password |
| POST | `/auth/logout` | Private | Destroy the server session and clear the cookie |
| GET | `/auth/me` | Private | Get current user profile |

#### Login Request Example
```json
POST /api/auth/login
{
  "username": "admin",
  "password": "password123"
}

Response (also sets the httpOnly `ndalamahub.sid` cookie; no token in the body):
{
  "user": {
    "id": "64f5d8b8e1234567890abcde",
    "username": "admin",
    "role": "platform_admin",
    "company": "64f5d8b8e1234567890abcdf",
    "firstName": "Jane",
    "lastName": "Doe",
    "email": "jane@example.com"
  }
}
```

### 👥 User Management Routes (`/api/users`)

| Method | Endpoint | Access | Description |
|--------|----------|--------|-------------|
| GET | `/users` | employer_hr+ | Get all users (company-scoped) |
| GET | `/users/:id` | Private | Get user by ID |
| POST | `/users` | employer_hr+ | Create new user |
| PUT | `/users/:id` | Private | Update user (own or authorized) |
| PUT | `/users/:id/password` | Private | Change user password |
| DELETE | `/users/:id` | employer_hr+ | Delete user |

#### Create User Request Example
```json
POST /api/users
{
  "firstName": "John",
  "lastName": "Doe",
  "username": "johndoe",
  "email": "john.doe@company.com",
  "phone": "+260971234567",
  "password": "securePassword123",
  "role": "borrower",
  "company": "64f5d8b8e1234567890abcde",
  "department": "Finance",
  "employeeId": "EMP001"
}
```

### 🏢 Company Management Routes (`/api/companies`)

| Method | Endpoint | Access | Description |
|--------|----------|--------|-------------|
| GET | `/companies` | Private | Get all companies (role-filtered) |
| POST | `/companies` | platform_admin / lender_admin* | Create new company |
| PUT | `/companies/:id` | platform_admin | Update company |
| DELETE | `/companies/:id` | platform_admin | Delete company |

*Note: Lender admins can only create employer companies linked to their lender company.

#### Create Company Request Example
```json
POST /api/companies
{
  "name": "ABC Corporate Ltd",
  "type": "corporate",
  "lenderCompany": "64f5d8b8e1234567890abcde",
  "registrationNumber": "REG123456",
  "taxNumber": "TAX789012",
  "address": {
    "street": "123 Business Ave",
    "city": "Lusaka",
    "province": "Lusaka",
    "country": "Zambia",
    "postalCode": "10101"
  },
  "contactInfo": {
    "email": "contact@abccorp.com",
    "phone": "+260211234567",
    "website": "https://abccorp.com"
  }
}
```

### 💰 Loan Management Routes (`/api/loans`)

| Method | Endpoint | Access | Description |
|--------|----------|--------|-------------|
| GET | `/loans` | Private | Get loans (role-filtered, with pagination) |
| GET | `/loans/:id` | Private | Get loan details by ID |
| GET | `/loans/:id/summary` | Private | Get loan summary |
| POST | `/loans` | borrower | Submit loan application |
| PUT | `/loans/:id/approve` | employer_hr+ (excl. borrower) | Approve loan application |
| PUT | `/loans/:id/reject` | employer_hr+ (excl. borrower) | Reject loan application |
| PUT | `/loans/:id/disburse` | lender_admin | Disburse approved loan |
| PUT | `/loans/:id/repayment` | lender_admin, lender_officer | Record loan repayment |

#### Loan Application Request Example
```json
POST /api/loans
{
  "amount": 50000,
  "purpose": "Home improvement",
  "loanTerm": 24,
  "monthlyIncome": 15000,
  "collateral": "Vehicle - Toyota Camry 2018",
  "description": "Need funds for home renovation project"
}
```

#### Loan Approval Request Example
```json
PUT /api/loans/:id/approve
{
  "comments": "Application approved based on credit assessment",
  "approvedAmount": 45000,
  "approvedTerm": 24,
  "interestRate": 15.5
}
```

### 📊 Dashboard Routes (`/api/dashboard`)

| Method | Endpoint | Access | Description |
|--------|----------|--------|-------------|
| GET | `/dashboard/stats` | employer_admin+ | Admin dashboard statistics |
| GET | `/dashboard/hr-stats` | employer_hr+ | HR dashboard statistics |
| GET | `/dashboard/user-stats` | Private | User personal dashboard |

#### Dashboard Response Example
```json
GET /api/dashboard/user-stats
{
  "success": true,
  "data": {
    "loanSummary": {
      "totalLoans": 3,
      "activeLoans": 1,
      "pendingLoans": 1,
      "completedLoans": 1,
      "totalLoanAmount": 150000,
      "activeLoanAmount": 50000
    },
    "recentActivity": [...],
    "nextPaymentDue": {
      "amount": 2500,
      "dueDate": "2025-09-15T00:00:00.000Z",
      "loanNumber": "LN-2025-001"
    }
  }
}
```

### 📈 Reports Routes (`/api/reports`)

| Method | Endpoint | Access | Description |
|--------|----------|--------|-------------|
| GET | `/reports/overview` | employer_hr+ | Overview statistics |
| GET | `/reports/active-loans` | employer_hr+ | Active loans report |
| GET | `/reports/overdue-loans` | employer_hr+ | Overdue loans report |
| GET | `/reports/upcoming-payments` | employer_hr+ | Upcoming payments report |
| GET | `/reports/:type/export/:format` | employer_hr+ | Export reports (CSV/JSON) |

### ⚙️ System Routes (`/api/system`)

| Method | Endpoint | Access | Description |
|--------|----------|--------|-------------|
| GET | `/system/info` | lender_admin+ | System information |
| GET | `/system/overview` | platform_admin | Platform overview: lender counts, MRR, totals, health, recent billing activity |
| GET | `/system/health` | employer_admin+ | Health check |

### 🏥 Health Check

| Method | Endpoint | Access | Description |
|--------|----------|--------|-------------|
| GET | `/health` | Public | API health status |

## 📊 Response Formats

### Success Response
```json
{
  "success": true,
  "message": "Operation completed successfully",
  "data": {
    // Response data here
  }
}
```

### Error Response
```json
{
  "success": false,
  "message": "Error description",
  "error": "Detailed error message (development only)"
}
```

### Paginated Response
```json
{
  "success": true,
  "data": {
    "items": [...],
    "pagination": {
      "page": 1,
      "limit": 10,
      "total": 50,
      "totalPages": 5,
      "hasNext": true,
      "hasPrev": false
    }
  }
}
```

## 🔧 Frontend Integration Examples

### React/Next.js Integration

#### 1. API Service Setup
```javascript
// services/api.js
const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';

class ApiService {
  constructor() {
    this.baseURL = API_BASE_URL;
  }

  async request(endpoint, options = {}) {
    const config = {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
      ...options,
    };

    const response = await fetch(`${this.baseURL}${endpoint}`, config);
    
    if (!response.ok) {
      if (response.status === 401) {
        window.location.href = '/login';
        return;
      }
      throw new Error(`API Error: ${response.statusText}`);
    }

    return await response.json();
  }

  // Auth methods
  login(username, password) {
    return this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  }

  getCurrentUser() {
    return this.request('/auth/me');
  }

  // Loan methods
  getLoans(params = {}) {
    const query = new URLSearchParams(params).toString();
    return this.request(`/loans?${query}`);
  }

  createLoan(loanData) {
    return this.request('/loans', {
      method: 'POST',
      body: JSON.stringify(loanData),
    });
  }

  approveLoan(loanId, approvalData) {
    return this.request(`/loans/${loanId}/approve`, {
      method: 'PUT',
      body: JSON.stringify(approvalData),
    });
  }

  // Dashboard methods
  getDashboardStats() {
    return this.request('/dashboard/user-stats');
  }

  getHRDashboardStats() {
    return this.request('/dashboard/hr-stats');
  }
}

export default new ApiService();
```

#### 2. Authentication Hook
```javascript
// hooks/useAuth.js
import { useState, useEffect, createContext, useContext } from 'react';
import ApiService from '../services/api';

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // The session cookie decides whether this succeeds
    ApiService.getCurrentUser()
      .then(response => {
        setUser(response.data.user);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  const login = async (username, password) => {
    const response = await ApiService.login(username, password);
    setUser(response.user);
    return response;
  };

  const logout = async () => {
    await ApiService.request('/auth/logout', { method: 'POST' });
    setUser(null);
  };

  const hasPermission = (requiredRole) => {
    if (!user) return false;
    
    const roleHierarchy = {
      'platform_admin': 5,
      'lender_admin': 4,
      'lender_officer': 3,
      'employer_admin': 2,
      'employer_hr': 1,
      'borrower': 0
    };
    
    return roleHierarchy[user.role] >= roleHierarchy[requiredRole];
  };

  return (
    <AuthContext.Provider value={{ 
      user, 
      loading, 
      login, 
      logout, 
      hasPermission 
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
```

#### 3. Protected Route Component
```javascript
// components/ProtectedRoute.js
import { useAuth } from '../hooks/useAuth';
import { useRouter } from 'next/router';
import { useEffect } from 'react';

const ProtectedRoute = ({ children, requiredRole }) => {
  const { user, loading, hasPermission } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading) {
      if (!user) {
        router.push('/login');
      } else if (requiredRole && !hasPermission(requiredRole)) {
        router.push('/unauthorized');
      }
    }
  }, [user, loading, requiredRole]);

  if (loading) {
    return <div>Loading...</div>;
  }

  if (!user) {
    return null;
  }

  if (requiredRole && !hasPermission(requiredRole)) {
    return null;
  }

  return children;
};

export default ProtectedRoute;
```

## 🚀 Production Deployment

### Environment Configuration
```env
NODE_ENV=production
PORT=5000
MONGODB_URI=mongodb+srv://username:password@cluster.mongodb.net/ndalamahub
SESSION_SECRET=change-me-to-a-long-random-string
CORS_ORIGIN=https://your-frontend-domain.com
APP_URL=https://your-frontend-domain.com
```

### Security Checklist
- [ ] Use a long random SESSION_SECRET
- [ ] Configure MongoDB Atlas with IP whitelist
- [ ] Set up proper CORS origins
- [ ] Enable MongoDB Atlas encryption
- [ ] Configure rate limiting for production
- [ ] Set up SSL/TLS certificates
- [ ] Configure proper logging and monitoring
- [ ] Set up database backups
- [ ] Configure environment variables securely
- [ ] Review and test all API endpoints

### Docker Deployment (Optional)
```dockerfile
FROM node:18-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --only=production
COPY . .
EXPOSE 5000
CMD ["npm", "start"]
```

## 🛠️ Development Tools

### Available Scripts
```bash
pnpm start          # Start production server
pnpm run dev        # Start development server with nodemon
pnpm test           # Run tests (when configured)
pnpm run seed       # Seed database with sample data
```

### Testing the API
Use tools like Postman, Insomnia, or Thunder Client with the following base configuration:

- **Base URL**: `http://localhost:5000/api`
- **Headers**: 
  - `Content-Type: application/json`
  - Log in via `POST /auth/login` first; the client must keep the `ndalamahub.sid` session cookie (Postman and Insomnia do this with a cookie jar)

### Database Seeding
The seeder creates:
- Platform admin account
- Sample lender company
- Sample employer companies
- Test users with different roles
- Sample loan applications

## 📞 Support & Troubleshooting

### Common Issues

1. **MongoDB Connection Failed**
   - Ensure MongoDB is running
   - Check connection string format
   - Verify network connectivity

2. **Session / Cookie Issues** (login succeeds but later requests return 401)
   - Check SESSION_SECRET is set (the server will not boot without it)
   - Cross-site dev (frontend and API on different sites): set `CROSS_SITE_COOKIE=true` on the API; leave it unset in production
   - Behind a TLS proxy (e.g. Coolify): `app.set('trust proxy', 1)` is required (already set)
   - `CORS_ORIGIN` and `APP_URL` must match the client origin exactly, and the client must send credentials (`credentials: 'include'` / axios `withCredentials: true`)
   - Sessions expire after ~24h idle or 7 days absolute; log in again

3. **CORS Errors**
   - Configure proper CORS origins
   - Check frontend URL configuration

### Error Codes
- `400` - Bad Request (validation errors)
- `401` - Unauthorized (authentication required)
- `403` - Forbidden (insufficient permissions)
- `404` - Not Found (resource doesn't exist)
- `500` - Internal Server Error (server-side issues)

### Logging
The API logs important events and errors. Check console output for debugging information during development.

---

**Documentation Version**: 2.48  
**Last Updated**: August 31, 2025  
**API Version**: 1.0.0

For additional support, please refer to the changelog.md file for recent updates and changes.